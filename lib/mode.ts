import { alertPriority, readAlertLevel } from "./alerts.ts";
/**
 * Operator AFK mode: on (away), off (present, default), quiet (alerts and blocking questions only), auto (away; agents
 * answer their own questions within a scope: risky, all or choices).
 * The temmo.mode event carries the mode, timestamp and optional GitHub login. Latest timestamp wins.
 * Sessions learn the mode from claimInbox (recorded in session state) and from one fetch at SessionStart.
 * A failed fetch is unknown, not off: off is what the topic says when its cached history holds no mode envelope.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { broadcastTopic, isGithubLogin, listProjects, loadConfig } from "./config.ts";
import { pollCached, publish, type Cfg, type TransportEvent } from "./messaging.ts";
import { readState, statePath, withLock, writeState } from "./state.ts";
import type { StateConfig } from "./store.ts";
import { encodeEnvelope, parseWireEnvelope } from "./agui.ts";
// oxlint-disable-next-line typescript/no-explicit-any -- state and envelope JSON; validMode checks each field
type Json = any;

/** A mode and the time the operator set it (ms; 0 for the default). */
export interface Mode {
  mode: string;
  ts: number;
  scope?: string;
}

export const MODES: string[] = ["on", "off", "quiet", "auto"];
// Which questions auto mode answers itself: all but risky kinds, every one, or only those with options.
export const AUTO_SCOPES: string[] = ["risky", "all", "choices"];
export const DEFAULT_AUTO_SCOPE = "risky";
// The ask_question kinds that still reach the phone under scope risky.
export const RISK_KINDS: string[] = ["paid", "destructive", "merge", "scope"];
export const DEFAULT_MODE: Readonly<Mode> = Object.freeze({ mode: "off", ts: 0 });
const HISTORY = "12h"; // policy window: a mode older than this no longer describes the operator
// The mode this machine last read for the project, beside its sessions, so a session with no record of its own knows it.
const PROJECT_MODE_FILE = "operator-mode.json";
export { MACHINE_PREFIXES, WAKE_ENV, WAKE_PROMPT, machinePrompt, operatorPrompt } from "./machine-prompt.ts";

type ModeReadOptions = { poll?: (cfg: Cfg, topic: string, since: string) => Promise<Array<{ message: string }>> };

/** The mode envelope as {mode, ts}, or null for anything else. */
export function parseMode(raw: unknown): Mode | null {
  const m = parseWireEnvelope(raw);
  if (m?.kind !== "mode" || m.from !== "operator") return null;
  if (!MODES.includes(m.mode) || !Number.isSafeInteger(m.ts) || m.ts < 0) return null;
  return withScope(m.mode, m.ts, m.scope);
}

// A mode record; auto carries its scope, an unknown or missing one read as the default.
function withScope(mode: string, ts: number, scope: unknown): Mode {
  if (mode !== "auto") return { mode, ts };
  return { mode, ts, scope: AUTO_SCOPES.includes(scope as string) ? scope as string : DEFAULT_AUTO_SCOPE };
}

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

/** Latest mode in a list of bus events (oldest first); a tie goes to the later event. */
export function latestMode(events: Array<{ message: string }>, start: Mode | null = null): Mode | null {
  let best = start;
  for (const ev of events) {
    const m = parseMode(ev.message);
    if (m && (!best || m.ts >= best.ts)) best = m;
  }
  return best;
}

/** Merge a mode into session state in place; returns true when it changed the state. */
export function recordMode(state: { mode?: Json; [key: string]: unknown }, m: Mode | null | undefined): boolean {
  if (!m || (state.mode && Number(state.mode.ts) > m.ts)) return false;
  if (state.mode?.mode === m.mode && state.mode?.ts === m.ts && state.mode?.scope === m.scope) return false;
  state.mode = withScope(m.mode, m.ts, m.scope);
  return true;
}

// A recorded mode as {mode, ts}, or null for anything else (missing, half-written, or an unknown mode name).
function validMode(m: Json): Mode | null {
  return m && MODES.includes(m.mode) && Number.isFinite(m.ts) ? withScope(m.mode, m.ts, m.scope) : null;
}

/** The newest of the given modes by ts, or null when none of them is one. */
function newestMode(...modes: unknown[]): Mode | null {
  let best: Mode | null = null;
  for (const cand of modes) {
    const m = validMode(cand);
    if (m && (!best || m.ts > best.ts)) best = m;
  }
  return best;
}

function projectModeFile(cfg: StateConfig): string {
  return path.join(cfg.stateDir, cfg.project, PROJECT_MODE_FILE);
}

/**
 * The last mode any session on this machine read for the project, or null when none has.
 * The topic keeps mode envelopes for 12 hours, so a mode set earlier is gone from its cache; this record keeps it.
 */
export function projectMode(cfg: StateConfig): Mode | null {
  try {
    return validMode(JSON.parse(readFileSync(projectModeFile(cfg), "utf8")));
  } catch {
    return null;
  }
}

/**
 * Records the mode this machine read for the project, for a later session whose own read fails.
 * Any successful read counts, including one that found no envelope (off, read at that moment); a failed read does not.
 */
export function saveProjectMode(cfg: Cfg, m: Mode | null | undefined): void {
  if (!validMode(m) || !((m as Mode).ts > 0)) return;
  const seen = projectMode(cfg);
  if (seen && seen.ts >= (m as Mode).ts) return;
  try {
    writeState(projectModeFile(cfg), withScope((m as Mode).mode, (m as Mode).ts, (m as Mode).scope));
  } catch { /* no project record only costs the fallback */ }
}

/** The newest mode recorded for this session or for the project, without network; null when neither has one. */
export function recordedMode(cfg: StateConfig): Mode | null {
  return newestMode(readState(statePath(cfg)).mode, projectMode(cfg));
}

/** Mode recorded locally for this session or peer, without network; a mode nothing recorded reads as the default off. */
export function storedMode(cfg: Cfg): Mode {
  return recordedMode(cfg) ?? { ...DEFAULT_MODE };
}

/**
 * The current mode, or null when this session cannot tell: the read failed and neither this session nor the project
 * records a mode. Null is not off — only a read of the topic, or the local record of one, may say off.
 */
export async function currentModeKnown(cfg: Cfg, { poll = pollCached }: ModeReadOptions = {}): Promise<Mode | null> {
  if (!cfg.enabled) return null;
  let read: Mode | null;
  try {
    read = latestMode(await poll(cfg, broadcastTopic(cfg.project), HISTORY));
  } catch {
    // An unreachable topic says nothing about the mode: the last read on this machine stands, and no record is unknown.
    return recordedMode(cfg);
  }
  const file = statePath(cfg);
  const r = await withLock<Mode>(file, async () => {
    const state = readState(file);
    // A successful read is knowledge: with no envelope in the cached history the mode is off. That record carries
    // ts 0, so any real envelope outranks it, and the mode note announces the default once, as documented.
    if (recordMode(state, read ?? DEFAULT_MODE)) writeState(file, state);
    return validMode(state.mode) ?? { ...DEFAULT_MODE };
  }).catch(() => ({ locked: false as const }));
  const mode: Mode = (r.locked ? r.value : validMode(read)) ?? { ...DEFAULT_MODE };
  saveProjectMode(cfg, mode);
  return mode;
}

/** Fetch the latest mode from the broadcast topic, record it locally, and return it; unknown reads as the default off. */
export async function currentMode(cfg: Cfg, opts: ModeReadOptions = {}): Promise<Mode> {
  return (await currentModeKnown(cfg, opts)) ?? { ...DEFAULT_MODE };
}

/** Publish one mode envelope to each config's broadcast topic; by names the UI user; scope applies to auto only. Returns per-project results; never throws. */
export async function publishMode(cfgs: Cfg[], mode: string, { now = Date.now(), send = publish, by, scope }: { now?: number; send?: typeof publish; by?: string; scope?: string } = {}): Promise<Array<{ project: string; ok: boolean; error?: string }>> {
  if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(", ")}`);
  if (by !== undefined && !isGithubLogin(by)) throw new Error("by must be a GitHub login");
  if (scope !== undefined && (mode !== "auto" || !AUTO_SCOPES.includes(scope))) throw new Error(`scope must be one of ${AUTO_SCOPES.join(", ")}, with mode auto`);
  const fields = { from: "operator", mode, ts: now, ...(mode === "auto" ? { scope: scope ?? DEFAULT_AUTO_SCOPE } : {}), ...(by ? { by } : {}) };
  return Promise.all(cfgs.map(async (cfg) => {
    try {
      await send(cfg, broadcastTopic(cfg.project), encodeEnvelope("mode", fields, cfg.wire), { title: `temmo: operator AFK mode ${mode}${mode === "auto" ? ` ${fields.scope}` : ""}`, priority: alertPriority(readAlertLevel(), "other") });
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
    const m = newestMode(state.mode, projectMode(cfg));
    if (!m) return "";
    if (!force && (state.modeNotedTs ?? 0) === m.ts) return "";
    state.modeNotedTs = m.ts;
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
  const m = await currentMode(cfg).catch(() => storedMode(cfg));
  const file = statePath(cfg);
  const r = await withLock<string>(file, async () => {
    const state = readState(file);
    if (!force && (state.modeNotedTs ?? 0) === m.ts) return "";
    const wasAuto = state.modeNotedAuto === true;
    state.modeNotedTs = m.ts;
    if (m.mode === "auto") state.modeNotedAuto = true;
    else delete state.modeNotedAuto;
    writeState(file, state);
    if (m.mode === "auto") return modeNote("auto", { session: cfg.session, afkWaitS: cfg.afkWaitS, scope: m.scope });
    return wasAuto ? `[temmo] Operator AFK mode is ${m.mode.toUpperCase()}, no longer AUTO: questions and permission prompts reach the operator again.` : "";
  }).catch(() => ({ locked: false as const }));
  return r.locked ? r.value : "";
}
