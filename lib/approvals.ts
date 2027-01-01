/**
 * Phone approvals: a permission prompt (or Claude's AskUserQuestion) turned into a question on the broadcast topic
 * that the operator answers from the UI or the phone, only while AFK mode is on or quiet.
 * Claude's AskUserQuestion is asked in PreToolUse (decideQuestion): a phone answer returns permissionDecision "allow" with updatedInput.answers.
 * In mode off (Claude and Codex) the hook publishes the same fields as {kind:"approval-view", mode:"terminal"}, a view-only card, and a
 * later hook event of that session closes it with reason "terminal". Codex's hook returns no decision at once. Claude's, whose
 * dialog shows while the hook runs, marks the card waits:true and stays for a phone answer, which the UI offers once the operator is away.
 * The temmo.approval event carries the card. "reply <id> allow|deny" or a choice answer replies; only a reply the bus
 * stamped operator-verified (lib/operator-token.ts) decides, so another bus client's reply grants nothing.
 * The temmo.approval-end event closes both card types.
 * No answer, AFK turned off by the operator, an operator Skip, the hook being killed, or any failure returns no decision,
 * so the harness shows its own terminal prompt. Nothing here ever allows on its own; AFK auto mode alone denies, with
 * no card: a question (the agent then picks its own option) in every scope, a permission prompt in scope all.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { broadcastTopic } from "./config.ts";
import { cleanQuestions, fitApprovalEnvelope, glanceable, text, type CleanQuestion } from "./approval-card.ts";
import { publish, sendMessage, streamEvents, type Cfg } from "./messaging.ts";
import { deepLink } from "./deep-link.ts";
import { alertPriority, readAlertLevel } from "./alerts.ts";
import { autoAnswers, autoRefusesApprovals, currentModeKnown, projectMode, storedMode } from "./mode.ts";
import { DEFAULT_AWAY } from "./mode-record.ts";
import { isKilled, isRunning } from "./process.ts";
import { watchCall } from "./transcript.ts";
import { AUTO_ANSWER, recordAutoQuestions } from "./questions.ts";
import { approvalEnd, parseChoice, waitForOperatorReply } from "./operator.ts";
import { sendReceipts } from "./receipts.ts";
import { statePath, withLock, writeState } from "./state.ts";
import { nextPermission, readOwned } from "./sessions/registry.ts";
import { summarize } from "../web/lib/activity-rows.js";

export { cleanQuestions, glanceable, parseChoice };

export const APPROVAL_ID = /^[a-f0-9]{12}$/;
// "skipped": the operator dismissed the card from the UI; the hook returns no decision, as on afk-off.
export const END_REASONS = ["allowed", "denied", "answered", "timeout", "afk-off", "cancelled", "terminal", "skipped"];
// Hosts whose terminal prompts get a view-only card in mode off, and the hook events that close it.
export const TERMINAL_HOSTS = new Set(["claude", "codex"]);
const TOOL_END_KEYS = new Set(["posttooluse", "posttoolusefailure"]);
const TURN_END_KEYS = new Set(["stop", "stopfailure", "userpromptsubmit", "sessionend"]);
const TERMINAL_OPEN_MAX = 20;
// A card whose hook waits lives as long as the hook may; the PermissionRequest hook timeout in hooks.json is longer.
const WAITING_CARD_MS = 11 * 60 * 60_000;
const DIALOG_POLL_MS = 1000;
// The first Claude Code measured to draw its dialog while the PermissionRequest hook runs, and to take the hook's late answer.
const DIALOG_OVER_HOOK = [2, 1, 353];
const SUMMARY_MAX = 300;
const TOOL_MAX = 128;
// "always": allow, and let the runner answer the same tool kind for the rest of an owned session (Cursor).
const ALWAYS = /^always$/i;
// "allow signed:<token>": a signed approval's reply (lib/approval-request.ts); the token is checked there, not here.
const ALLOW = /^(allow|approve|yes|y|ok|allow\s+signed:\S+)$/i;
const DENY = /^(deny|reject|no|n)$/i;
const END_TIMEOUT_MS = 1500;
const DENY_MESSAGE = "The operator denied this from the Temmo phone UI.";
// What a permission prompt refused by AFK auto mode (scope all) tells the agent.
export const AUTO_APPROVAL_DENIED = "The operator is in auto mode (scope all) and reviews no permission prompts, so this call is not allowed. "
  + "Proceed without it or choose another way, and record your choice and why in your task progress.";
// Claude modes an allowed PermissionRequest may switch a terminal session to (updatedPermissions setMode).
export const CLAUDE_SWITCH_MODES = new Set(["default", "acceptEdits", "auto", "bypassPermissions"]);

// oxlint-disable-next-line typescript/no-explicit-any -- hook input is harness JSON read field by field
type Json = any;
type Mode = ReturnType<typeof storedMode>;
type ModeRead = (cfg: Cfg) => Mode | null | Promise<Mode | null>;
type Send = typeof publish;
type Stream = typeof streamEvents;
export type ApprovalRequest = { tool: string; summary: string; input: Json; glance?: boolean; questions?: CleanQuestion[] };
// scope "session" allows the same tool kind for the rest of an owned session; "once" (or none) allows this call.
// switchTo: the Claude mode an allow also switches the session to.
// message: the deny reason the agent reads, when it is not the operator's.
export type Decision = { behavior: "allow" | "deny"; answers?: Record<string, string>; scope?: "once" | "session"; switchTo?: string; message?: string };
type HookDecision = { behavior: string; message?: string; updatedInput?: Json; updatedPermissions?: Json[] };
type Proc = { pid: number; start: string };
// proc: the harness process showing the prompt, when this machine can name it.
type TerminalCard = { id: string; tool: string; summary: string; expiresAt: number; proc?: Proc };
export type ApprovalOptions = { host?: string; key?: string; input?: Json; signal?: AbortSignal; now?: () => number; stream?: Stream; send?: Send; mode?: ModeRead; saved?: SavedRead; dialogOpen?: boolean; headless?: boolean; proc?: Proc | null };
type SavedRead = (cfg: Cfg) => string | undefined;

/** Whether the harness shows its dialog while the hook still runs. An unmeasured version counts as no: a waiting hook would hide the prompt. */
export function dialogOverHook(harness: string, env: NodeJS.ProcessEnv): boolean {
  const version = /^claude-code_(\d+)-(\d+)-(\d+)_/.exec(env.AI_AGENT ?? "")?.slice(1).map(Number);
  if (harness !== "claude" || !version) return false;
  const at = version.findIndex((part, i) => part !== DIALOG_OVER_HOOK[i]);
  return at < 0 || version[at] > DIALOG_OVER_HOOK[at];
}

// A terminal session's saved /permission mode (registry entry); a runner-owned session changes mode through the runner.
function savedPermission(cfg: Cfg): string | undefined {
  if (!cfg.session || readOwned(cfg, cfg.session)) return undefined;
  return nextPermission(cfg, { id: `${cfg.peer}#${cfg.session}`, label: cfg.session });
}

/** The Claude mode this prompt's Allow should switch the session to: its saved /permission mode when it differs from the live one, else "". */
export function switchTarget(liveMode: unknown, saved: string | undefined): string {
  return saved && CLAUDE_SWITCH_MODES.has(saved) && saved !== liveMode ? saved : "";
}

// Tool input as the one-line summary the Activity view shows; a command array is joined first.
function inputSummary(input: Json): string {
  if (input === undefined || input === null) return "";
  const value = input && typeof input === "object" && Array.isArray(input.command) ? { ...input, command: input.command.join(" ") } : input;
  return text(summarize(typeof value === "string" ? value : JSON.stringify(value)), SUMMARY_MAX);
}

/** The request a hook input asks the operator for: {tool, summary, input, questions?}, or null. */
export function approvalRequest(host: string | undefined, key: string | undefined, msg: Json): ApprovalRequest | null {
  if (host === "cursor") {
    if (key === "beforeshellexecution" && typeof msg.command === "string") return { tool: "Shell", summary: inputSummary({ command: msg.command }), input: msg, glance: glanceable("Shell", { command: msg.command }) };
    if (key === "beforemcpexecution") return { tool: text(msg.tool_name, TOOL_MAX) || "MCP", summary: inputSummary(msg.tool_input), input: msg };
    return null;
  }
  if (key !== "permissionrequest" || typeof msg.tool_name !== "string") return null;
  const tool = text(msg.tool_name, TOOL_MAX);
  // Grok Build's own question tool takes the same `questions` shape as Claude's (measured 2026-12-20).
  if (host === "claude" && (tool === "AskUserQuestion" || tool === "ask_user_question")) {
    const questions = cleanQuestions(msg.tool_input?.questions);
    return questions ? { tool, summary: text(questions[0].question, SUMMARY_MAX), input: msg.tool_input, questions } : null;
  }
  return { tool, summary: inputSummary(msg.tool_input), input: msg.tool_input, glance: glanceable(tool, msg.tool_input) };
}

/** The approval envelope within the wire message cap (MESSAGE_MAX_BYTES); null if it cannot fit. */
export function approvalMessage(cfg: Cfg, host: string, req: Omit<ApprovalRequest, "input">, { id, expiresAt, ts = new Date().toISOString(), view = false, waits = false, owned = false, switchTo = "" }: { id: string; expiresAt: number; ts?: string; view?: boolean; waits?: boolean; owned?: boolean; switchTo?: string }): string | null {
  // A view-only card has its own kind, so readers that answer "approval" envelopes never offer Allow / Deny for it.
  const kind = view ? "approval-view" : "approval";
  const base = {
    ...(view ? { mode: "terminal" } : {}), ...(waits ? { waits } : {}), from: cfg.peer, ...(cfg.session ? { session: cfg.session } : {}),
    harness: host, id, tool: req.tool, summary: req.summary, expiresAt, ts, ...(owned ? { owned: true } : {}), ...(switchTo ? { switchTo } : {}), ...(req.glance && !view && !switchTo ? { glance: true } : {}),
  };
  return fitApprovalEnvelope(kind, base, req.questions, cfg.wire);
}

/** A phone reply as a decision: {behavior:"allow"|"deny"}, scope "session" for "always", or {behavior:"allow", answers} for a choice; null when unusable. */
export function replyDecision(req: { questions?: CleanQuestion[] }, answer: string): Decision | null {
  if (req.questions) {
    const answers = parseChoice(req.questions, answer);
    return answers ? { behavior: "allow", answers } : null;
  }
  if (ALWAYS.test(answer.trim())) return { behavior: "allow", scope: "session" };
  if (ALLOW.test(answer.trim())) return { behavior: "allow" };
  if (DENY.test(answer.trim())) return { behavior: "deny" };
  return null;
}

/** Hook output for a decision; null means no decision (the harness's own prompt). */
export function approvalOutput(host: string | undefined, decision: Decision | null, req?: ApprovalRequest) {
  if (host === "cursor") {
    if (!decision) return { permission: "ask" };
    return decision.behavior === "allow"
      ? { permission: "allow", user_message: "Allowed from the Temmo phone UI.", agent_message: "The operator allowed this from their phone." }
      : { permission: "deny", user_message: decision.message ? "Denied by Temmo AFK auto mode." : "Denied from the Temmo phone UI.", agent_message: decision.message ?? DENY_MESSAGE };
  }
  if (!decision) return {};
  let body: HookDecision = decision.behavior === "allow" ? { behavior: "allow" } : { behavior: "deny", message: decision.message ?? DENY_MESSAGE };
  // Claude's AskUserQuestion takes the answers in updatedInput, next to the original questions.
  if (host === "claude" && decision.answers) body = { behavior: "allow", updatedInput: { ...(req as ApprovalRequest).input, answers: decision.answers } };
  // Claude applies a setMode update to the running session, the one way a terminal session's mode changes from outside.
  if (host === "claude" && body.behavior === "allow" && decision.switchTo) body.updatedPermissions = [{ type: "setMode", mode: decision.switchTo, destination: "session" }];
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: body } };
}

function terminalFile(cfg: Cfg): string {
  return statePath(cfg).replace(/\.json$/, ".terminal.json");
}

// This session's open view-only cards.
function openTerminalCards(cfg: Cfg): TerminalCard[] {
  try {
    const list = JSON.parse(readFileSync(terminalFile(cfg), "utf8")).open;
    return Array.isArray(list) ? list.filter((c: Json) => APPROVAL_ID.test(c?.id) && typeof c.tool === "string" && typeof c.summary === "string" && Number.isFinite(c.expiresAt)) : [];
  } catch {
    return [];
  }
}

// Applies change to the open list under the lock and returns the cards it removed.
async function updateTerminalCards(cfg: Cfg, change: (open: TerminalCard[]) => TerminalCard[]): Promise<TerminalCard[]> {
  const file = terminalFile(cfg);
  const r = await withLock(file, async () => {
    const before = openTerminalCards(cfg);
    const after = change(before).slice(-TERMINAL_OPEN_MAX);
    writeState(file, { open: after });
    return before.filter((c) => !after.some((a) => a.id === c.id));
  });
  return r.locked ? r.value : [];
}

const endMessage = (cfg: Cfg, id: string, reason: string) => approvalEnd(cfg, id, reason, cfg.session ? { session: cfg.session } : {});

// The life of a card no hook waits on: long enough that one raised by the last prompt typed still shows, and is pushed, when the operator goes idle.
function viewOnlyMs(cfg: Cfg): number {
  return (projectMode(cfg)?.away ?? DEFAULT_AWAY).idle * 60_000 + cfg.approvalS * 1000;
}

// Mode off: the card shows in the UI without answer buttons; the terminal prompt answers it. waits: this hook stays for a phone answer.
async function publishTerminalCard(cfg: Cfg, host: string, req: ApprovalRequest, { now, send, waits = false, proc }: { now: () => number; send: Send; waits?: boolean; proc?: Proc | null }): Promise<TerminalCard | null> {
  if (!TERMINAL_HOSTS.has(host) || !cfg.session) return null;
  const id = randomBytes(6).toString("hex");
  const expiresAt = now() + (waits ? WAITING_CARD_MS : viewOnlyMs(cfg));
  const message = approvalMessage(cfg, host, req, { id, expiresAt, view: true, waits });
  if (!message) return null;
  const sender = `${cfg.peer}#${cfg.session}`;
  const title = (req.questions ? `Question in the terminal for ${sender}: ${req.summary}` : `${req.tool} waits in the terminal for ${sender}: ${req.summary}`).slice(0, 200);
  await send(cfg, broadcastTopic(cfg.project), message, { title, priority: alertPriority(readAlertLevel(), "question", 2), click: deepLink({ project: cfg.project }), signal: AbortSignal.timeout(END_TIMEOUT_MS) });
  const t = now();
  const card = { id, tool: req.tool, summary: req.summary, expiresAt, ...(proc ? { proc: { pid: proc.pid, start: proc.start } } : {}) };
  await updateTerminalCards(cfg, (open) => [...open.filter((c) => c.expiresAt > t), card]);
  return card;
}

/** Whether the process showing this session's terminal card has died; false when this machine holds no record of it. */
export function terminalCardDead(cfg: Cfg, id: string): boolean {
  const proc = openTerminalCards(cfg).find((c) => c.id === id)?.proc;
  return Boolean(proc) && !isRunning(proc);
}

/** Closes a card whose process died; published first, so a failed publish leaves it for the next try. */
export async function closeDeadCard(cfg: Cfg, id: string, send: Send = publish, onPublished?: Json): Promise<void> {
  await send(cfg, broadcastTopic(cfg.project), endMessage(cfg, id, "cancelled"), { title: "temmo approval cancelled", priority: 1, signal: AbortSignal.timeout(END_TIMEOUT_MS), onPublished });
  await updateTerminalCards(cfg, (open) => open.filter((c) => c.id !== id));
}

// The phone's answer to a prompt whose dialog is already open; null once the terminal answered it or the harness left.
async function answerOverDialog(cfg: Cfg, req: ApprovalRequest, card: TerminalCard, { now, stream, send, signal, t0, transcript }: { now: () => number; stream: Stream; send: Send; signal?: AbortSignal; t0: number; transcript: unknown }): Promise<Decision | null> {
  const over = new AbortController();
  const callEnded = watchCall(transcript, { tool: req.tool, input: req.input, since: t0 });
  // Why nothing would read an answer any more, or "". Claude's death does not stop the hook, nor does every terminal answer.
  let why = "";
  const check = () => (why ||= signal?.aborted || (card.proc && (!isRunning(card.proc) || isKilled(card.proc.pid))) ? "cancelled" : callEnded?.() ? "terminal" : "");
  const watch = setInterval(() => { if (check() || !openTerminalCards(cfg).some((c) => c.id === card.id)) over.abort(); }, DIALOG_POLL_MS);
  const outcome = await waitForOperatorReply({
    cfg, topic: broadcastTopic(cfg.project), id: card.id, deadline: Date.now() + card.expiresAt - now(), signal: signal ? AbortSignal.any([signal, over.signal]) : over.signal,
    mode: "stream", since: String(Math.floor(t0 / 1000)), questions: req.questions, stream, read: (reply) => reply.verified ? replyDecision(req, reply.answer) : null,
  }).finally(() => clearInterval(watch));
  const mine = await updateTerminalCards(cfg, (open) => open.filter((c) => c.id !== card.id));
  if (!mine.length) return null;
  // Read again: the answer may have come after the prompt closed and before the next poll.
  const closed = check();
  const decision = !closed && outcome.status === "reply" ? outcome.value : null;
  if (decision) sendReceipts(cfg, [(outcome as { messageId: string }).messageId]);
  await endCard(cfg, req, card.id, decision, closed || outcome.status, send);
  return decision;
}

/**
 * Closes this session's view-only cards once the terminal prompt resolved: PostToolUse(Failure) closes the oldest card
 * with the same tool and summary; Stop, StopFailure, UserPromptSubmit and SessionEnd close them all. Returns the closed ids.
 */
export async function closeTerminalCards(cfg: Cfg, { host, key, input = {}, send = publish }: ApprovalOptions = {}): Promise<string[]> {
  if (!cfg.enabled || !cfg.session || !TERMINAL_HOSTS.has(host as string) || !(TOOL_END_KEYS.has(key as string) || TURN_END_KEYS.has(key as string))) return [];
  if (!openTerminalCards(cfg).length) return [];
  let match = (_c: TerminalCard) => true;
  if (TOOL_END_KEYS.has(key as string)) {
    const req = approvalRequest(host, "permissionrequest", input);
    if (!req) return [];
    match = (c) => c.tool === req.tool && c.summary === req.summary;
  }
  const closed = await updateTerminalCards(cfg, (open) => {
    if (TURN_END_KEYS.has(key as string)) return [];
    const hit = open.find(match);
    return open.filter((c) => c !== hit);
  }).catch((): TerminalCard[] => []);
  await Promise.all(closed.map((c) => send(cfg, broadcastTopic(cfg.project), endMessage(cfg, c.id, "terminal"),
    { title: "temmo approval terminal", priority: 1, signal: AbortSignal.timeout(END_TIMEOUT_MS) }).catch(() => {})));
  return closed.map((c) => c.id);
}

function askedFile(cfg: Cfg): string {
  return statePath(cfg).replace(/\.json$/, ".asked.json");
}

// Records the AskUserQuestion call the PreToolUse hook took, so its PermissionRequest posts no second card.
async function markAsked(cfg: Cfg, toolUseId: unknown): Promise<void> {
  if (typeof toolUseId !== "string" || !toolUseId) return;
  const file = askedFile(cfg);
  await withLock(file, async () => writeState(file, { toolUseId }));
}

function askedByPreTool(cfg: Cfg, toolUseId: unknown): boolean {
  if (typeof toolUseId !== "string" || !toolUseId) return false;
  try {
    return JSON.parse(readFileSync(askedFile(cfg), "utf8")).toolUseId === toolUseId;
  } catch {
    return false;
  }
}

/**
 * What AFK auto mode tells the agent in place of the phone, recording it as fyi progress, or "" when the request goes to
 * the phone: a question gets the auto answer in every scope (it has no risk kind), a permission prompt is refused in scope all.
 */
export async function autoDecline(cfg: Cfg, mode: Mode | null | undefined, req: { tool: string; summary: string; questions?: Array<{ question: string; options?: Array<{ label: string }> }> }): Promise<string> {
  if (req.questions?.length) {
    if (!autoAnswers(mode, { options: true })) return "";
    await recordAutoQuestions(cfg, req.questions);
    return AUTO_ANSWER;
  }
  if (!autoRefusesApprovals(mode)) return "";
  await sendMessage(cfg, "all", `Approval: ${req.tool}: ${req.summary}\nauto: refused`, { priority: "fyi", progress: true }).catch(() => {});
  return AUTO_APPROVAL_DENIED;
}

/**
 * Posts the request as a card and waits for the phone reply, then posts its end envelope.
 * Returns {decision} when the phone answered, null when no card went out or nobody answered.
 */
async function endCard(cfg: Cfg, req: ApprovalRequest, id: string, decision: Decision | null, status: string, send: Send): Promise<void> {
  const reason = decision ? (req.questions ? "answered" : decision.behavior === "allow" ? "allowed" : "denied") : status;
  // The operator's Skip already closed the card.
  if (reason !== "skipped") await send(cfg, broadcastTopic(cfg.project), endMessage(cfg, id, reason), { title: `temmo approval ${reason}`, priority: 1, signal: AbortSignal.timeout(END_TIMEOUT_MS) }).catch(() => {});
}

async function phoneRound(cfg: Cfg, host: string, req: ApprovalRequest, { now, stream, send, signal, baseTs, switchTo = "" }: { now: () => number; stream: Stream; send: Send; signal?: AbortSignal; baseTs: number; switchTo?: string }): Promise<{ decision: Decision } | null> {
  const id = randomBytes(6).toString("hex");
  const t0 = now();
  const deadline = t0 + cfg.approvalS * 1000;
  const message = approvalMessage(cfg, host, req, { id, expiresAt: deadline, switchTo });
  if (!message) return null;
  const sender = cfg.session ? `${cfg.peer}#${cfg.session}` : cfg.peer;
  const title = (req.questions ? `Question from ${sender}: ${req.summary}` : `Approve ${req.tool} for ${sender}: ${req.summary}`).slice(0, 200);
  try {
    await send(cfg, broadcastTopic(cfg.project), message, { title, priority: alertPriority(readAlertLevel(), "question", 4), click: deepLink({ project: cfg.project }) });
  } catch {
    return null;
  }
  const outcome = await waitForOperatorReply({
    cfg, topic: broadcastTopic(cfg.project), id, deadline, signal, mode: "stream", since: String(Math.floor(t0 / 1000)),
    // Only a reply the bus stamped operator-verified decides; a shared-token "reply <id> allow" grants nothing.
    questions: req.questions, afterMode: baseTs, stream, read: (reply) => reply.verified ? replyDecision(req, reply.answer) : null,
  });
  const decision = outcome.status === "reply" ? outcome.value : null;
  if (decision) sendReceipts(cfg, [(outcome as { messageId: string }).messageId]);
  await endCard(cfg, req, id, decision, outcome.status, send);
  return decision ? { decision } : null;
}

/**
 * Asks the operator's phone about one permission request and returns the hook output.
 * Returns the no-decision output immediately when approvals are disabled or the request is unknown, and when AFK mode
 * is off after publishing a view-only card (Claude and Codex); with dialogOpen it then waits behind the open dialog for
 * a phone answer. A mode that cannot be read is not off: only a reading
 * of off publishes the view-only card, so a headless session is never told the operator is at a terminal.
 * headless: a one-prompt run (`claude -p`) has no terminal, so its request takes phone answers in every AFK mode.
 * Claude: a session in auto mode keeps its prompts unless a saved /permission mode differs; that card's Allow also switches the mode.
 */
export async function decideApproval(cfg: Cfg, {
  host, key, input = {}, signal, now = Date.now, stream = streamEvents, send = publish,
  mode = host === "cursor" ? storedMode : currentModeKnown, saved = savedPermission, dialogOpen = false, headless = false, proc,
}: ApprovalOptions = {}) {
  const none = approvalOutput(host, null);
  const req = approvalRequest(host, key, input);
  if (!cfg.enabled || !req || cfg.approvalS <= 0) return none;
  // The PreToolUse hook already put this AskUserQuestion on the phone (decideQuestion).
  if (req.questions && askedByPreTool(cfg, input.tool_use_id)) return none;
  // Cursor fires this before every shell command, so it reads the mode recorded locally instead of polling the bus.
  // Cursor publishes no card either way (it is not a terminal host), so its default off claims nothing about AFK.
  const base = await Promise.resolve(mode(cfg)).catch(() => null);
  // Cursor asks before every shell command, so its one-prompt runs never wait on the phone while AFK is off.
  if (base?.mode === "off" && (!headless || host === "cursor")) {
    const t0 = now();
    const card = await publishTerminalCard(cfg, host as string, req, { now, send, waits: dialogOpen, proc }).catch(() => null);
    if (!card || !dialogOpen) return none;
    return approvalOutput(host, await answerOverDialog(cfg, req, card, { now, stream, send, signal, t0, transcript: input.transcript_path }), req);
  }
  const declined = await autoDecline(cfg, base, req);
  if (declined) return approvalOutput(host, { behavior: "deny", message: declined }, req);
  const switchTo = host === "claude" && !req.questions ? switchTarget(input.permission_mode, saved(cfg)) : "";
  // A session in Claude's auto mode keeps its own prompts; only a pending /permission switch goes to the phone.
  if (host === "claude" && input.permission_mode === "auto" && !switchTo) return none;
  // A null base is an unreadable mode: ask the phone, which is also what an unreadable publish makes a no-op.
  const outcome = await phoneRound(cfg, host as string, req, { now, stream, send, signal, baseTs: headless ? Infinity : base?.ts ?? 0, switchTo });
  if (!outcome) return none;
  return approvalOutput(host, switchTo && outcome.decision.behavior === "allow" ? { ...outcome.decision, switchTo } : outcome.decision, req);
}

/**
 * PreToolUse for Claude's AskUserQuestion: the phone's answers come back as permissionDecision "allow" with
 * updatedInput.answers, which skips the terminal dialog. Returns {} (the terminal dialog) when no answer comes.
 * Mode off publishes a view-only card; the PostToolUse of the call closes it. As in decideApproval, only a mode read
 * as off publishes that card: an unreadable mode still asks the phone, so it never claims the operator is present.
 */
export async function decideQuestion(cfg: Cfg, {
  host = "claude", input = {}, signal, now = Date.now, stream = streamEvents, send = publish, mode = currentModeKnown, dialogOpen = false, headless = false, proc,
}: ApprovalOptions = {}) {
  const req = approvalRequest(host, "permissionrequest", input);
  if (!cfg.enabled || !req?.questions || cfg.approvalS <= 0) return {};
  const base = await Promise.resolve(mode(cfg)).catch(() => null);
  // The dialog opens only after this hook returns, so its own PermissionRequest hook publishes the card and waits.
  if (base?.mode === "off" && dialogOpen && !headless) return {};
  await markAsked(cfg, input.tool_use_id).catch(() => {});
  if (base?.mode === "off" && !headless) {
    await publishTerminalCard(cfg, host, req, { now, send, proc }).catch(() => {});
    return {};
  }
  // AFK auto mode: the agent picks its own option; the reason reaches it as the tool's result.
  const declined = await autoDecline(cfg, base, req);
  if (declined) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: declined } };
  const outcome = await phoneRound(cfg, host, req, { now, stream, send, signal, baseTs: headless ? Infinity : base?.ts ?? 0 });
  if (!outcome) return {};
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...input.tool_input, answers: outcome.decision.answers } } };
}
