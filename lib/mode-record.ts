/**
 * The operator's AFK record and the mode it resolves to. Pure, so the hooks, the runner and the UI agree.
 * A record joins three parts, each decided by its own newest time, so records merge in any order on any machine:
 * the mode the operator set by hand (ts), what to do while away (away.ts), and the newest prompt typed in a terminal (prompt).
 */
import { parseWireEnvelope } from "./agui.ts";

/** A mode and the time it began (ms; 0 for the default). */
export interface Mode {
  mode: string;
  ts: number;
  scope?: string;
}

/** The mode agents get once the operator is idle at every terminal, and the idle minutes that make them away. */
export interface AwayPolicy {
  mode: string;
  scope?: string;
  idle: number;
  ts: number;
}

export interface ModeRecord extends Mode {
  /** The operator cleared their manual mode: terminal prompts decide, and the mode stands only until one is seen. */
  clear?: true;
  away?: AwayPolicy;
  prompt?: number;
}

/** Why the mode is what it is: set by hand, no terminal prompt ever seen, or a terminal prompt's age. */
export type ModeReason = "manual" | "no-signal" | "present" | "idle";

/** The mode in force and what decided it. */
export interface ShownMode {
  mode: Mode;
  why: ModeReason;
}

export const MODES: string[] = ["on", "off", "quiet", "auto"];
export const AWAY_MODES: string[] = ["on", "quiet", "auto"];
// Which questions auto mode answers itself: all but risky kinds, every one, or only those with options.
export const AUTO_SCOPES: string[] = ["risky", "all", "choices"];
export const DEFAULT_AUTO_SCOPE = "risky";
export const DEFAULT_MODE: Readonly<Mode> = Object.freeze({ mode: "off", ts: 0 });
export const IDLE_MINUTES: readonly [number, number] = [1, 240];
// Mode on, never auto: only the operator chooses auto.
export const DEFAULT_AWAY: Readonly<AwayPolicy> = Object.freeze({ mode: "on", idle: 10, ts: 0 });

// How far ahead another machine's clock may run before its prompt is dropped; a far-off time would outrank every later prompt.
const CLOCK_SLACK_MS = 5 * 60_000;

const isTime = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function isIdleMinutes(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= IDLE_MINUTES[0] && (value as number) <= IDLE_MINUTES[1];
}

/** A mode; auto carries its scope, an unknown or missing one read as the default. */
export function withScope(mode: string, ts: number, scope: unknown): Mode {
  if (mode !== "auto") return { mode, ts };
  return { mode, ts, scope: AUTO_SCOPES.includes(scope as string) ? scope as string : DEFAULT_AUTO_SCOPE };
}

function readAway(value: unknown): AwayPolicy | undefined {
  const away = value as Partial<AwayPolicy> | null | undefined;
  if (!away || !AWAY_MODES.includes(away.mode as string) || !isIdleMinutes(away.idle) || !isTime(away.ts)) return undefined;
  return { ...withScope(away.mode as string, away.ts, away.scope), idle: away.idle };
}

/** A stored or received record, or null for anything else (missing, half-written, or an unknown mode name). */
export function readRecord(value: unknown): ModeRecord | null {
  const m = value as Partial<ModeRecord> | null | undefined;
  if (!m || !MODES.includes(m.mode as string) || !isTime(m.ts)) return null;
  const away = readAway(m.away);
  return {
    ...withScope(m.mode as string, m.ts, m.scope),
    ...(m.clear === true ? { clear: true as const } : {}),
    ...(away ? { away } : {}),
    ...(isTime(m.prompt) && m.prompt > 0 && m.prompt < Date.now() + CLOCK_SLACK_MS ? { prompt: m.prompt } : {}),
  };
}

/** The mode envelope as a record, or null for anything else. */
export function parseMode(raw: unknown): ModeRecord | null {
  const m = parseWireEnvelope(raw);
  return m?.kind === "mode" && m.from === "operator" ? readRecord(m) : null;
}

/** Joins two records part by part, newest first; a tie goes to b. */
export function mergeRecords(a: ModeRecord | null | undefined, b: ModeRecord | null | undefined): ModeRecord | null {
  if (!a || !b) return b ?? a ?? null;
  const set = b.ts >= a.ts ? b : a;
  const away = !a.away || (b.away && b.away.ts >= a.away.ts) ? b.away : a.away;
  const prompt = Math.max(a.prompt ?? 0, b.prompt ?? 0);
  return {
    ...withScope(set.mode, set.ts, set.scope),
    ...(set.clear ? { clear: true as const } : {}),
    ...(away ? { away } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

/** The mode in force now, and why. A manual mode wins until cleared; with no terminal prompt ever seen the last one stands. */
export function explainMode(record: ModeRecord, now: number = Date.now()): ShownMode {
  const manual = withScope(record.mode, record.ts, record.scope);
  if (record.ts > 0 && !record.clear) return { mode: manual, why: "manual" };
  if (!record.prompt) return { mode: manual, why: "no-signal" };
  const { idle, mode, scope, ts } = record.away ?? DEFAULT_AWAY;
  const awayAt = record.prompt + idle * 60_000;
  if (now < awayAt) return { mode: { mode: "off", ts: Math.max(record.prompt, record.ts) }, why: "present" };
  return { mode: withScope(mode, Math.max(awayAt, record.ts, ts), scope), why: "idle" };
}

export function resolveMode(record: ModeRecord, now?: number): Mode {
  return explainMode(record, now).mode;
}
