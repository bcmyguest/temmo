// The latest plan usage each harness reported, per window, in <state dir>/account-usage.json. Host-wide: one login per harness.
import { join } from "node:path";
import { autoDefaults } from "./config.ts";
import { epochMs, LIMIT_WINDOW_NAMES } from "./limits.ts";
import { readJson, writeJson, withLockSync } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- harness JSON, every field is checked before use
type Json = any;
/** One window in one report. limit names a second Codex limit, "" for the plan's own. A null name, limit or reset was left out, so its last value stands; a null percent was sent but is unreadable. */
export type WindowReport = { key: string; name: string | null; limit: string | null; percent: number | null; resetsAt: number | null };
export type AccountUsageReport = { harness: string; windows: WindowReport[] };
/** A window's last reading, taken at `at`. unreadable: a later report's percent could not be read; percent is null with no reading in this window. */
export type UsageWindow = { key: string; name: string; limit: string; percent: number | null; unreadable: boolean; resetsAt: number | null; at: number };

export const USAGE_WARN_PERCENT_DEFAULT = 90;
// An unchanged report rewrites the file at most once a minute.
const REFRESH_MS = 60_000;
const DAY_MINUTES = 1440;
const DAY_MS = DAY_MINUTES * 60_000;
// Overage passes 100; a figure past this is a wrong unit, not a reading.
const PERCENT_MAX = 150;
// The longest window seen is Codex's 30 days; a reset past this is a wrong unit.
const RESET_MAX_MS = 32 * DAY_MS;
// A harness's own word for a limit; anything else (an address, an id with a slash) is neither stored nor shown.
const LIMIT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
const STORED_KEY = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,59}$/;
const OTHER_LIMIT = "other limit";

const usageFile = (stateDir: string) => join(stateDir, "account-usage.json");
const isRecord = (value: Json): boolean => value !== null && typeof value === "object" && !Array.isArray(value);
const isLimitName = (value: unknown): value is string => typeof value === "string" && LIMIT_NAME.test(value);
const percentFrom = (value: number): number | null => value >= 0 && value <= PERCENT_MAX ? value : null;
const isPercent = (value: unknown): value is number => typeof value === "number" && percentFrom(value) !== null;

function resetFrom(value: unknown, now: number): number | null {
  const ms = epochMs(value);
  return ms !== null && ms <= now + RESET_MAX_MS ? ms : null;
}

/** Claude's rate_limit_info as a report: every readable window in unifiedWindows, else the one the event names. Null with neither. */
export function claudeUsage(info: Json, now = Date.now()): AccountUsageReport | null {
  const read = (found: [string, Json][]) => found
    .filter(([key, window]) => isLimitName(key) && typeof window?.utilization === "number")
    .map(([key, window]) => ({ key, name: LIMIT_WINDOW_NAMES[key] ?? key.replaceAll("_", " "), limit: "", percent: percentFrom(window.utilization * 100), resetsAt: resetFrom(window.resetsAt, now) }));
  const unified = isRecord(info?.unifiedWindows) ? read(Object.entries(info.unifiedWindows)) : [];
  const windows = unified.length ? unified : read([[info?.rateLimitType, info]]);
  return windows.length ? { harness: "claude", windows } : null;
}

const PLAN_WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

/** The Agent SDK's plan usage answer as a report: percents run 0 to 100 and resets are ISO dates, unlike rate_limit_info. Null when no plan limit applies (an API key). */
export function claudePlanUsage(answer: Json, now = Date.now()): AccountUsageReport | null {
  if (!answer?.rate_limits_available || !isRecord(answer.rate_limits)) return null;
  const { model_scoped: scoped, ...limits } = answer.rate_limits;
  const plan = PLAN_WINDOWS.map(key => [key, LIMIT_WINDOW_NAMES[key], limits[key]] as const);
  // A model's window takes the key its rate_limit_event uses, so the two sources fill one bar.
  const models = (Array.isArray(scoped) ? scoped : []).filter(entry => entry?.display_name && LIMIT_NAME.test(`weekly ${entry.display_name}`)).map(entry => {
    const name = `weekly ${entry.display_name}`;
    return [Object.keys(LIMIT_WINDOW_NAMES).find(key => LIMIT_WINDOW_NAMES[key] === name) ?? `model:${entry.display_name}`, name, entry] as const;
  });
  const windows = [...plan, ...models].filter(([, , window]) => typeof window?.utilization === "number")
    .map(([key, name, window]) => ({ key, name, limit: "", percent: percentFrom(window.utilization), resetsAt: resetFrom(Date.parse(window.resets_at), now) }));
  return windows.length ? { harness: "claude", windows } : null;
}

function durationName(minutes: unknown): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes === 7 * DAY_MINUTES) return "weekly";
  if (minutes % DAY_MINUTES === 0) return `${minutes / DAY_MINUTES}-day`;
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
}

/** Codex's RateLimitSnapshot as a report. An update is sparse: a missing window or field keeps its last value. */
export function codexUsage(snapshot: Json, now = Date.now()): AccountUsageReport | null {
  const limitId = snapshot?.limitId ?? "codex";
  const id = isLimitName(limitId) ? limitId : "other";
  const limit = id === "codex" ? "" : isLimitName(snapshot?.limitName) ? snapshot.limitName : null;
  const windows = ["primary", "secondary"].filter(slot => typeof snapshot?.[slot]?.usedPercent === "number").map(slot => {
    const { usedPercent, windowDurationMins, resetsAt } = snapshot[slot];
    return { key: `${id}:${slot}`, name: durationName(windowDurationMins), limit, percent: percentFrom(usedPercent), resetsAt: resetFrom(resetsAt, now) };
  });
  return windows.length ? { harness: "codex", windows } : null;
}

/** Codex's account/rateLimits/read answer as a report: every limit it names, else the plan's own. */
export function codexPlanUsage(answer: Json, now = Date.now()): AccountUsageReport | null {
  const named = isRecord(answer?.rateLimitsByLimitId) ? Object.entries<Json>(answer.rateLimitsByLimitId).map(([limitId, snapshot]) => ({ ...snapshot, limitId })) : [];
  const windows = (named.length ? named : [answer?.rateLimits]).flatMap(snapshot => codexUsage(snapshot, now)?.windows ?? []);
  return windows.length ? { harness: "codex", windows } : null;
}

function isStored([key, window]: [string, Json]): boolean {
  return STORED_KEY.test(key) && isRecord(window) && isLimitName(window.name) && (window.limit === "" || isLimitName(window.limit))
    && (isPercent(window.percent) || window.percent === null) && typeof window.unreadable === "boolean" && Number.isFinite(window.at) && (window.resetsAt === null || Number.isFinite(window.resetsAt));
}

// The file's readings; a wrong shape at any level is no reading.
function readStored(file: string): Record<string, Record<string, Omit<UsageWindow, "key">>> {
  const stored = readJson<Json>(file);
  if (!isRecord(stored)) return {};
  return Object.fromEntries(Object.entries<Json>(stored).filter(([harness, windows]) => LIMIT_NAME.test(harness) && isRecord(windows))
    .map(([harness, windows]) => [harness, Object.fromEntries(Object.entries<Json>(windows).filter(isStored))]));
}

/** Records a report as the harness's latest reading. Never waits: a held lock throws at once, and the next report carries the reading. */
export function recordAccountUsage(stateDir: string, { harness, windows }: AccountUsageReport, now = Date.now()): void {
  const file = usageFile(stateDir);
  const merge = (last: Record<string, Omit<UsageWindow, "key">> = {}) => windows.filter(({ resetsAt }) => resetsAt === null || resetsAt > now).map(({ key, name, limit, percent, resetsAt }) => {
    const previous = last[key];
    const kept = previous?.resetsAt && previous.resetsAt > now ? previous.resetsAt : null;
    // An unreadable percent keeps the reading and its age, unless that reading's window has ended.
    const reading = percent === null && previous && (previous.resetsAt === null || kept) ? { percent: previous.percent, at: previous.at } : { percent, at: now };
    return [key, { name: name ?? previous?.name ?? "usage", limit: limit ?? previous?.limit ?? OTHER_LIMIT, ...reading, unreadable: percent === null, resetsAt: resetsAt ?? kept }] as const;
  });
  const stored = readStored(file)[harness] ?? {};
  const fresh = merge(stored).every(([key, next]) => {
    const last = stored[key];
    return last && last.name === next.name && last.limit === next.limit && last.percent === next.percent && last.unreadable === next.unreadable && last.resetsAt === next.resetsAt && now - last.at < REFRESH_MS;
  });
  if (fresh) return;
  const result = withLockSync(file, () => {
    const all = readStored(file);
    writeJson(file, { ...all, [harness]: { ...all[harness], ...Object.fromEntries(merge(all[harness])) } });
  }, { waitMs: 0 });
  if (!result.locked) throw new Error("account usage file is locked");
}

/** Each harness's last reading per window, ended windows included; web/lib/usage-view.js decides which still count. */
export function readAccountUsage(stateDir: string): Record<string, UsageWindow[]> {
  return Object.fromEntries(Object.entries(readStored(usageFile(stateDir))).map(([harness, windows]) => [harness,
    Object.entries(windows).map(([key, { name, limit, percent, unreadable, resetsAt, at }]) => ({ key, name, limit, percent, unreadable, resetsAt, at }))]));
}

/** The percent used at which Home warns: defaults.json usageWarnPercent, 1 to 100; anything else is the default. */
export function usageWarnPercent(env: NodeJS.ProcessEnv = process.env): number {
  const value = autoDefaults(env)?.usageWarnPercent;
  return typeof value === "number" && value >= 1 && value <= 100 ? value : USAGE_WARN_PERCENT_DEFAULT;
}
