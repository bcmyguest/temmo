// The latest plan usage each harness reported, per window, in <state dir>/account-usage.json. Host-wide: one login per harness.
import { join } from "node:path";
import { autoDefaults } from "./config.ts";
import { LIMIT_WINDOW_NAMES } from "./limits.ts";
import { readJson, writeJson, withLockSync } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- harness JSON, every field is checked before use
type Json = any;
/** One window in one report; a null field means the harness left it out, so the last value stands. */
export type WindowReport = { key: string; name: string | null; percent: number; resetsAt: number | null };
export type AccountUsageReport = { harness: string; windows: WindowReport[] };
export type UsageWindow = { key: string; name: string; percent: number; resetsAt: number | null; at: number };
type Stored = Record<string, Record<string, Omit<UsageWindow, "key">>>;

export const USAGE_WARN_PERCENT_DEFAULT = 90;
// An unchanged report rewrites the file at most once a minute.
const REFRESH_MS = 60_000;
const DAY_MINUTES = 1440;
// Codex names a limit after a model; anything else (an address, an id with a slash) is not shown.
const LIMIT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

const resetMs = (seconds: unknown): number | null => typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
const usageFile = (stateDir: string) => join(stateDir, "account-usage.json");
const isPercent = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Claude's rate_limit_info as a report: every window in unifiedWindows, else the one the event names. Null with no utilization. */
export function claudeUsage(info: Json): AccountUsageReport | null {
  const unified = info?.unifiedWindows && typeof info.unifiedWindows === "object" ? Object.entries<Json>(info.unifiedWindows) : [];
  const found = unified.length ? unified : [[info?.rateLimitType, info] as [string, Json]];
  const windows = found.filter(([key, window]) => typeof key === "string" && isPercent(window?.utilization)).map(([key, window]) => ({
    key, name: LIMIT_WINDOW_NAMES[key] ?? key.replaceAll("_", " "), percent: window.utilization * 100, resetsAt: resetMs(window.resetsAt),
  }));
  return windows.length ? { harness: "claude", windows } : null;
}

function durationName(minutes: unknown): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes === 7 * DAY_MINUTES) return "weekly";
  if (minutes % DAY_MINUTES === 0) return `${minutes / DAY_MINUTES}-day`;
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
}

/** Codex's RateLimitSnapshot as a report. An update is sparse: a missing window or field keeps its last value. */
export function codexUsage(snapshot: Json): AccountUsageReport | null {
  const limitId = typeof snapshot?.limitId === "string" ? snapshot.limitId : "codex";
  const label = typeof snapshot?.limitName === "string" && LIMIT_NAME.test(snapshot.limitName) ? snapshot.limitName : "";
  const windows = ["primary", "secondary"].filter(slot => isPercent(snapshot?.[slot]?.usedPercent)).map(slot => {
    const { usedPercent, windowDurationMins, resetsAt } = snapshot[slot];
    const name = durationName(windowDurationMins);
    return { key: `${limitId}:${slot}`, name: name && label ? `${name} ${label}` : name, percent: usedPercent, resetsAt: resetMs(resetsAt) };
  });
  return windows.length ? { harness: "codex", windows } : null;
}

/** Records a report as the harness's latest reading. */
export function recordAccountUsage(stateDir: string, { harness, windows }: AccountUsageReport, now = Date.now()): void {
  const file = usageFile(stateDir);
  const stored = readJson<Stored>(file)?.[harness] ?? {};
  const merge = (last: Stored[string]) => windows.filter(({ resetsAt }) => resetsAt === null || resetsAt > now).map(({ key, name, percent, resetsAt }) => {
    const previous = last[key];
    const kept = previous?.resetsAt && previous.resetsAt > now ? previous.resetsAt : null;
    return [key, { name: name ?? previous?.name ?? "usage", percent, resetsAt: resetsAt ?? kept, at: now }] as const;
  });
  const fresh = merge(stored).every(([key, next]) => {
    const last = stored[key];
    return last && last.name === next.name && last.percent === next.percent && last.resetsAt === next.resetsAt && now - last.at < REFRESH_MS;
  });
  if (fresh) return;
  const result = withLockSync(file, () => {
    const all = readJson<Stored>(file) ?? {};
    writeJson(file, { ...all, [harness]: { ...all[harness], ...Object.fromEntries(merge(all[harness] ?? {})) } });
  });
  if (!result.locked) throw new Error("account usage file is locked");
}

/** Each harness's windows whose reset has not passed. */
export function readAccountUsage(stateDir: string, now = Date.now()): Record<string, UsageWindow[]> {
  const stored = readJson<Stored>(usageFile(stateDir)) ?? {};
  return Object.fromEntries(Object.entries(stored).map(([harness, windows]) => [harness,
    Object.entries(windows).map(([key, window]) => ({ key, ...window })).filter(({ resetsAt }) => resetsAt === null || resetsAt > now)]));
}

/** The percent used at which Home warns: defaults.json usageWarnPercent, 1 to 100; anything else is the default. */
export function usageWarnPercent(env: NodeJS.ProcessEnv = process.env): number {
  const value = autoDefaults(env)?.usageWarnPercent;
  return typeof value === "number" && value >= 1 && value <= 100 ? value : USAGE_WARN_PERCENT_DEFAULT;
}
