import { alertPriority, readAlertLevel } from "./alerts.ts";
/**
 * Operator AFK mode: on (away), off (present, default), quiet (alerts and blocking questions only), auto (away; agents
 * answer their own questions within a scope: risky, all or choices).
 * The mode is what the operator set by hand, or else what terminal prompts say (lib/mode-record.ts resolves it).
 * The temmo.mode event carries the hand-set mode, its time and optional GitHub login, and may add the away policy and
 * the newest terminal prompt. Each part's latest time wins.
 * Sessions learn the mode from claimInbox (recorded in session state) and from one fetch at SessionStart.
 * A failed fetch is unknown, not off: off is what the topic says when its cached history holds no mode envelope.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { broadcastTopic, isGithubLogin, listProjects, loadConfig } from "./config.ts";
import { pollCached, publish, type Cfg } from "./messaging.ts";
import { readState, statePath, withLock, writeState } from "./state.ts";
import type { StateConfig } from "./store.ts";
import { encodeEnvelope } from "./agui.ts";
import {
  AUTO_SCOPES, DEFAULT_AUTO_SCOPE, DEFAULT_MODE, MODES, explainMode, mergeRecords, parseMode, readRecord, resolveMode, withScope,
  type AwayPolicy, type Mode, type ModeRecord, type ShownMode,
} from "./mode-record.ts";
// oxlint-disable-next-line typescript/no-explicit-any -- state and envelope JSON; readRecord checks each field
type Json = any;

// The ask_question kinds that still reach the phone under scope risky.
export const RISK_KINDS: string[] = ["paid", "destructive", "merge", "scope"];
const HISTORY = "12h"; // how far back a read looks on the topic; the project record keeps anything older
// The mode this machine last read for the project, beside its sessions, so a session with no record of its own knows it.
const PROJECT_MODE_FILE = "operator-mode.json";
export { AUTO_SCOPES, DEFAULT_AUTO_SCOPE, DEFAULT_MODE, MODES, parseMode, type Mode, type ModeRecord } from "./mode-record.ts";
export { WAKE_ENV, WAKE_PROMPT, machinePrompt, operatorPrompt, withoutAgentNotes } from "./machine-prompt.ts";

type ModeReadOptions = { poll?: (cfg: Cfg, topic: string, since: string) => Promise<Array<{ message: string }>> };

/** Whether the operator is away from the terminal: every mode but off. */
export function isAway(mode: string | undefined): boolean {
  return mode === "on" || mode === "quiet" || mode === "auto";
}

/** Whether the Stop hook waits for the operator after ask_question or wait_for_operator: modes on and auto. */
export function waitsAtStop(mode: string | undefined): boolean {
  return mode === "on" || mode === "auto";
}

/** Whether auto mode answers an agent's question itself; risky kinds wait under scope risky, free text under choices. */
export function autoAnswers(m: Mode | null | undefined, { options = false, kind }: { options?: boolean; kind?: string } = {}): boolean {
  if (m?.mode !== "auto") return false;
  switch (m.scope ?? DEFAULT_AUTO_SCOPE) {
    case "all": return true;
    case "choices": return options;
    default: return !kind;
  }
}

/** Whether auto mode refuses a permission prompt itself, without the phone: scope all only, and never by allowing it. */
export function autoRefusesApprovals(m: Mode | null | undefined): boolean {
  return m?.mode === "auto" && (m.scope ?? DEFAULT_AUTO_SCOPE) === "all";
}

/** The record a list of bus events adds up to (oldest first), on top of start; a tie goes to the later event. */
export function latestMode(events: Array<{ message: string }>, start: ModeRecord | null = null): ModeRecord | null {
  return events.reduce((best, ev) => mergeRecords(best, parseMode(ev.message)), start);
}

const sameRecord = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Merge a record into session state in place; returns true when it changed the state. */
export function recordMode(state: { mode?: Json; [key: string]: unknown }, m: ModeRecord | null | undefined): boolean {
  if (!m) return false;
  const merged = mergeRecords(readRecord(state.mode), m);
  if (sameRecord(state.mode, merged)) return false;
  state.mode = merged;
  return true;
}

function projectModeFile(cfg: StateConfig): string {
  return path.join(cfg.stateDir, cfg.project, PROJECT_MODE_FILE);
}

/**
 * What this machine last knew for the project, or null when nothing was read or set here.
 * The topic keeps mode envelopes for 12 hours, so a mode set earlier is gone from its cache; this record keeps it.
 */
export function projectMode(cfg: StateConfig): ModeRecord | null {
  try {
    return readRecord(JSON.parse(readFileSync(projectModeFile(cfg), "utf8")));
  } catch {
    return null;
  }
}

/** Merges a record into the project's, for later sessions and for reads that fail. A record that says nothing is not kept. */
export async function saveProjectMode(cfg: StateConfig, m: ModeRecord | null | undefined): Promise<void> {
  if (!m || !(m.ts > 0 || m.prompt || m.away)) return;
  const file = projectModeFile(cfg);
  // Merged under the lock: two hooks writing at once must not drop a mode the operator set.
  await withLock(file, async () => {
    const seen = projectMode(cfg);
    const merged = mergeRecords(seen, m);
    if (!sameRecord(seen, merged)) writeState(file, merged);
  }).catch(() => {}); // no project record only costs the fallback
}

/** Everything recorded for this session and its project, without network; null when neither has a record. */
function localRecord(cfg: StateConfig): ModeRecord | null {
  return mergeRecords(projectMode(cfg), readRecord(readState(statePath(cfg)).mode));
}

/** The mode the local records resolve to, without network; null when there is none. */
export function recordedMode(cfg: StateConfig): Mode | null {
  const record = localRecord(cfg);
  return record && resolveMode(record);
}

/** Mode recorded locally for this session or peer, without network; a mode nothing recorded reads as the default off. */
export function storedMode(cfg: Cfg): Mode {
  return recordedMode(cfg) ?? { ...DEFAULT_MODE };
}

/**
 * The current mode, or null when this session cannot tell: the read failed and neither this session nor the project
 * records a mode. Null is not off — only a read of the topic, or the local record of one, may say off.
 */
export async function currentModeKnown(cfg: Cfg, opts: ModeReadOptions = {}): Promise<Mode | null> {
  const record = await currentRecord(cfg, opts);
  return record && resolveMode(record);
}

/** The record currentModeKnown resolves: the topic's last 12 hours joined with what this machine recorded. */
export async function currentRecord(cfg: Cfg, { poll = pollCached }: ModeReadOptions = {}): Promise<ModeRecord | null> {
  if (!cfg.enabled) return null;
  let read: ModeRecord | null;
  try {
    read = latestMode(await poll(cfg, broadcastTopic(cfg.project), HISTORY));
  } catch {
    // An unreachable topic says nothing about the mode: the last read on this machine stands, and no record is unknown.
    return localRecord(cfg);
  }
  const file = statePath(cfg);
  await withLock(file, async () => {
    const state = readState(file);
    // A successful read is knowledge: with no envelope in the cached history the mode is off. That record carries
    // ts 0, so any real envelope outranks it, and the mode note announces the default once, as documented.
    if (recordMode(state, read ?? DEFAULT_MODE)) writeState(file, state);
  }).catch(() => {});
  await saveProjectMode(cfg, read);
  return mergeRecords(localRecord(cfg), read) ?? { ...DEFAULT_MODE };
}

/** Fetch the latest mode from the broadcast topic, record it locally, and return it; unknown reads as the default off. */
export async function currentMode(cfg: Cfg, opts: ModeReadOptions = {}): Promise<Mode> {
  return (await currentModeKnown(cfg, opts)) ?? { ...DEFAULT_MODE };
}

/** Publish one mode envelope to each config's broadcast topic; by names the UI user; scope applies to auto only. Returns per-project results; never throws. */
export async function publishMode(cfgs: Cfg[], mode: string, { now = Date.now(), send = publish, by, scope }: { now?: number; send?: typeof publish; by?: string; scope?: string } = {}): Promise<PublishResult[]> {
  if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(", ")}`);
  if (by !== undefined && !isGithubLogin(by)) throw new Error("by must be a GitHub login");
  if (scope !== undefined && (mode !== "auto" || !AUTO_SCOPES.includes(scope))) throw new Error(`scope must be one of ${AUTO_SCOPES.join(", ")}, with mode auto`);
  const set = withScope(mode, now, scope);
  return sendRecord(cfgs, set, `temmo: operator AFK mode ${[set.mode, set.scope].filter(Boolean).join(" ")}`, { send, priority: alertPriority(readAlertLevel(), "other"), by });
}

/** Hands the mode back to terminal prompts, or changes what happens while away. Every part this machine knows travels along. */
export async function publishAfk(cfgs: Cfg[], { clear = false, away }: { clear?: boolean; away?: Omit<AwayPolicy, "ts"> }, { now = Date.now(), send = publish, by }: { now?: number; send?: typeof publish; by?: string } = {}): Promise<PublishResult[]> {
  if (by !== undefined && !isGithubLogin(by)) throw new Error("by must be a GitHub login");
  const known = projectRecord(cfgs);
  const record = readRecord({ ...known, ...(clear ? { clear: true, ts: now } : {}), ...(away ? { away: { ...away, ts: now } } : {}) });
  if (!record || (away && record.away?.ts !== now)) throw new Error("invalid away policy");
  return sendRecord(cfgs, record, clear ? "temmo: AFK follows the terminal" : "temmo: away policy changed", { send, priority: alertPriority(readAlertLevel(), "other"), by });
}

/** What this machine recorded across the given projects; the mode is one for all of them. */
export function projectRecord(cfgs: StateConfig[]): ModeRecord {
  return cfgs.map(projectMode).reduce(mergeRecords, null) ?? { ...DEFAULT_MODE };
}

type PublishResult = { project: string; ok: boolean; error?: string };

/** Sends one record to each project's broadcast topic and keeps it on this machine once sent; never throws. */
export async function sendRecord(cfgs: Cfg[], record: ModeRecord, title: string, { send = publish, priority, by, signal }: { send?: typeof publish; priority?: number; by?: string; signal?: AbortSignal } = {}): Promise<PublishResult[]> {
  // A version without detection reads ts 0 as "set just now"; a cleared mode from ts 1 loses to any real one there and says the same here.
  const never = record.ts > 0 ? {} : { ts: 1, clear: true };
  const fields = { from: "operator", ...record, ...never, ...(by ? { by } : {}) };
  return Promise.all(cfgs.map(async (cfg) => {
    try {
      await send(cfg, broadcastTopic(cfg.project), encodeEnvelope("mode", fields, cfg.wire), { title, priority, ...(signal ? { signal } : {}) });
      await saveProjectMode(cfg, record);
      return { project: cfg.project, ok: true };
    } catch (error) {
      return { project: cfg.project, ok: false, error: (error as Error).message };
    }
  }));
}

/** Operator configs for every project in projects.json; falls back to the environment's project. */
export function operatorConfigs(env: NodeJS.ProcessEnv = process.env): Cfg[] {
  const base = { ...env, TEMMO_PEER: "operator" };
  const seen = new Set();
  const cfgs: Cfg[] = [];
  for (const project of listProjects(env)) {
    const cfg = loadConfig(base, { cwd: project.root }) as Cfg;
    const key = `${cfg.url} ${cfg.project}`;
    if (cfg.enabled && !seen.has(key)) {
      seen.add(key);
      cfgs.push(cfg);
    }
  }
  if (!cfgs.length) {
    const cfg = loadConfig(base) as Cfg;
    if (cfg.enabled) cfgs.push(cfg);
  }
  return cfgs;
}

// What ask_question does under each auto scope, for the mode note.
const AUTO_SCOPE_NOTES = {
  risky: "ask_question answers itself unless you set kind; a question with kind goes to the operator's phone.",
  all: "ask_question answers itself for every question and permission prompts are refused; nothing reaches the operator's phone.",
  choices: "ask_question with options answers itself; a free-text question goes to the operator's phone.",
} satisfies Record<string, string>;

// Cursor's AskQuestion opens a dialog in the terminal only, and no hook carries it to the phone as Claude's AskUserQuestion is.
const NATIVE_QUESTION_NOTE = "Cursor's own AskQuestion tool shows only in the terminal and never reaches the phone: ask through ask_question instead.";

/** One-line rules an agent follows in each mode. */
export function modeNote(mode: string, { session = "", afkWaitS = 600, scope = DEFAULT_AUTO_SCOPE }: { session?: string; afkWaitS?: number; scope?: string } = {}): string {
  const s = session ? `session=${JSON.stringify(session)}` : "your session label";
  const minutes = Math.round(afkWaitS / 60);
  switch (mode) {
    case "on":
      return "[temmo] Operator AFK mode is ON: the operator is away from the terminal. "
        + `At each milestone, post a one-line progress note with the temmo send_to_all tool (progress=true, ${s}). `
        + `Ask anything that needs the human with the temmo ask_question tool (${s}); set important=true only when you cannot continue without the answer. `
        + `${NATIVE_QUESTION_NOTE} `
        + `To wait for the operator after your turn, call ask_question or the temmo wait_for_operator tool (${s}), then end your turn: the Stop hook waits up to ${minutes} min. `
        + "Otherwise your turn ends at once. An important question holds until it is answered.";
    case "auto":
      return `[temmo] Operator AFK mode is AUTO (scope ${scope}): the operator is away and wants you to decide routine steps yourself. `
        + `Do not ask about routine steps. At each milestone, post a one-line progress note with the temmo send_to_all tool (progress=true, ${s}). `
        + `${AUTO_SCOPE_NOTES[scope as keyof typeof AUTO_SCOPE_NOTES] ?? AUTO_SCOPE_NOTES.risky} `
        + `On every ask_question about paid spend, a destructive or irreversible action, pushing to main or merging, or a scope change, set kind honestly (${RISK_KINDS.join(", ")}). `
        + "An auto-answered question returns status auto at once: choose your recommended option, proceed, and record the choice and why in your task progress. "
        + "AskUserQuestion is answered the same way, so put a question with a kind to ask_question instead. "
        + `${NATIVE_QUESTION_NOTE} `
        + `wait_for_operator returns at once; proceed on your own judgment. A question that reaches the phone makes the Stop hook wait up to ${minutes} min.`;
    case "quiet":
      return "[temmo] Operator AFK mode is QUIET: send no progress messages. "
        + `Use the temmo ask_question tool (${s}) only for blocking questions, with important=true; the Stop hook holds until they are answered. `
        + `${NATIVE_QUESTION_NOTE} `
        + "Context alerts still go out automatically. Still answer operator messages.";
    default:
      return "[temmo] Operator AFK mode is OFF: the operator is at the terminal. Send no progress messages; answer operator messages as instructed.";
  }
}

// Each terminal prompt moves a detected mode's time, so such a mode is announced again only when it differs from the last note.
function noted(state: ReturnType<typeof readState>, { mode, why }: ShownMode): boolean {
  if ((state.modeNotedTs ?? 0) === mode.ts) return true;
  return (why === "present" || why === "idle") && state.modeNotedAs === noteKey(mode);
}

const noteKey = (m: Mode): string => [m.mode, m.scope].filter(Boolean).join(" ");

/**
 * The mode note this session has not seen yet (or always, with force), marking it as seen.
 * The default (no envelope seen) counts as already announced. Returns "" when there is nothing new.
 * With no mode recorded for this session it falls back to the project's last known one, and with none at all it says
 * nothing: announcing OFF for an unread mode is what told headless sessions the operator was at the terminal.
 */
export async function takeModeNote(cfg: Cfg, { force = false }: { force?: boolean } = {}): Promise<string> {
  if (!cfg.enabled || !cfg.session) return "";
  const file = statePath(cfg);
  const r = await withLock<string>(file, async () => {
    const state = readState(file);
    // A mode this machine never read is unknown, and unknown must not be announced as off.
    const record = mergeRecords(projectMode(cfg), readRecord(state.mode));
    if (!record) return "";
    const shown = explainMode(record);
    const m = shown.mode;
    if (!force && noted(state, shown)) return "";
    state.modeNotedTs = m.ts;
    state.modeNotedAs = noteKey(m);
    writeState(file, state);
    return modeNote(m.mode, { session: cfg.session, afkWaitS: cfg.afkWaitS, scope: m.scope });
  }).catch(() => ({ locked: false as const }));
  return r.locked ? r.value : "";
}

/**
 * The auto mode note for a runner-owned session, whose hooks stand down: once per mode change (or always, with force),
 * at SessionStart and on each new turn, so a session started before the change learns of it. Leaving auto says so once.
 */
export async function takeOwnedModeNote(cfg: Cfg, { force = false }: { force?: boolean } = {}): Promise<string> {
  if (!cfg.enabled || !cfg.session) return "";
  const shown = explainMode(await currentRecord(cfg).catch(() => null) ?? localRecord(cfg) ?? DEFAULT_MODE);
  const m = shown.mode;
  const file = statePath(cfg);
  const r = await withLock<string>(file, async () => {
    const state = readState(file);
    if (!force && noted(state, shown)) return "";
    const wasAuto = state.modeNotedAuto === true;
    state.modeNotedTs = m.ts;
    state.modeNotedAs = noteKey(m);
    if (m.mode === "auto") state.modeNotedAuto = true;
    else delete state.modeNotedAuto;
    writeState(file, state);
    if (m.mode === "auto") return modeNote("auto", { session: cfg.session, afkWaitS: cfg.afkWaitS, scope: m.scope });
    return wasAuto ? `[temmo] Operator AFK mode is ${m.mode.toUpperCase()}, no longer AUTO: questions and permission prompts reach the operator again.` : "";
  }).catch(() => ({ locked: false as const }));
  return r.locked ? r.value : "";
}
