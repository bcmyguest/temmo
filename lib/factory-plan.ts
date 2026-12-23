// A project's factory plan: the window its Scheduled state runs in and its daily run ceiling, in one named timezone.
// Both are optional. The file sits beside the project's factory marker (lib/factory-switch.ts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "./store.ts";

/** Days are 0 (Sunday) to 6 and name the day a window opens; an end at or before the start falls on the next day. */
export type FactoryWindow = { days: number[]; start: string; end: string };
export type FactoryPlan = { timeZone: string; window: FactoryWindow | null; runsPerDay: number | null };
/** Whether a window is open and when that changes; until is null when it never does. */
export type WindowState = { open: boolean; until: number | null };
export type DaySpan = { start: number; end: number };
export type PlanConfig = { stateDir: string; project: string };

export const RUNS_PER_DAY = [1, 500] as const;
const DAY = 86_400_000;
const MINUTE = 60_000;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

const planFile = (cfg: PlanConfig) => join(cfg.stateDir, cfg.project, "factory-plan.json");

export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function knownTimeZone(value: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; } catch { return false; }
}

/** The plan a stored or posted value holds. Throws on a value it cannot use, naming the field. */
export function parseFactoryPlan(raw: unknown): FactoryPlan {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("plan must be an object");
  const { timeZone, window, runsPerDay } = raw as Record<string, unknown>;
  if (typeof timeZone !== "string" || !timeZone || !knownTimeZone(timeZone)) throw new Error("timeZone must be an IANA name such as America/New_York");
  const [min, max] = RUNS_PER_DAY;
  if (runsPerDay !== undefined && runsPerDay !== null && !(Number.isInteger(runsPerDay) && (runsPerDay as number) >= min && (runsPerDay as number) <= max)) {
    throw new Error(`runsPerDay must be null (no ceiling) or a whole number from ${min} to ${max}`);
  }
  return { timeZone, window: window === undefined || window === null ? null : parseWindow(window), runsPerDay: (runsPerDay as number | null | undefined) ?? null };
}

function parseWindow(raw: unknown): FactoryWindow {
  const { days, start, end } = (typeof raw === "object" && raw ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(days) || !days.length || !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) throw new Error("window.days must list at least one day, 0 (Sunday) to 6");
  if (typeof start !== "string" || !CLOCK.test(start) || typeof end !== "string" || !CLOCK.test(end)) throw new Error("window.start and window.end must be HH:MM");
  return { days: [...new Set(days as number[])].sort((a, b) => a - b), start, end };
}

/** The stored plan, or null when there is none. Throws when the file is there and unusable, so no limit is dropped silently. */
export function readFactoryPlan(cfg: PlanConfig): FactoryPlan | null {
  const file = planFile(cfg);
  if (!existsSync(file)) return null;
  try { return parseFactoryPlan(readJson(file)); } catch (error) { throw new Error(`${file}: ${(error as Error).message}`, { cause: error }); }
}

export function writeFactoryPlan(cfg: PlanConfig, raw: unknown): FactoryPlan {
  const plan = parseFactoryPlan(raw);
  writeJson(planFile(cfg), plan, { indent: 2 });
  return plan;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock at an instant, as the UTC milliseconds that would show the same digits. */
function wallAt(at: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formats.set(timeZone, format);
  }
  const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
}

/**
 * The instant a wall clock time falls on. A time the autumn change repeats is its first or its last pass, as asked; a
 * time the spring change skips is the instant the clock jumps over it.
 */
function instantOf(wall: number, timeZone: string, pass: "first" | "last"): number {
  const guesses = [wall - DAY, wall + DAY].map((near) => wall - (wallAt(near, timeZone) - near));
  const real = guesses.filter((at) => wallAt(at, timeZone) === wall);
  if (!real.length) {
    let [before, after] = [guesses[1], guesses[0]];
    while (after - before > MINUTE) {
      const middle = before + Math.floor((after - before) / MINUTE / 2) * MINUTE;
      if (wallAt(middle, timeZone) < wall) before = middle; else after = middle;
    }
    return after;
  }
  return pass === "first" ? Math.min(...real) : Math.max(...real);
}

const midnight = (now: number, timeZone: string) => Math.floor(wallAt(now, timeZone) / DAY) * DAY;

/** The calendar day now falls on in a timezone, as its first instant and the next day's. */
export function dayOf(now: number, timeZone: string): DaySpan {
  const today = midnight(now, timeZone);
  return { start: instantOf(today, timeZone, "first"), end: instantOf(today + DAY, timeZone, "first") };
}

const clockMs = (value: string) => { const [hours, minutes] = value.split(":").map(Number); return (hours * 60 + minutes) * 60_000; };

/** Whether the window is open now, and when it next closes or opens. */
export function windowAt({ days, start, end }: FactoryWindow, timeZone: string, now: number): WindowState {
  const today = midnight(now, timeZone);
  const overnight = clockMs(end) <= clockMs(start) ? DAY : 0;
  const spans: { opens: number; closes: number }[] = [];
  for (let offset = -1; offset <= 8; offset++) {
    const day = today + offset * DAY;
    if (!days.includes(new Date(day).getUTCDay())) continue;
    const opens = instantOf(day + clockMs(start), timeZone, "first");
    const closes = instantOf(day + overnight + clockMs(end), timeZone, "last");
    if (closes <= opens) continue;
    const last = spans.at(-1);
    if (last && opens <= last.closes) last.closes = Math.max(last.closes, closes); else spans.push({ opens, closes });
  }
  const current = spans.find(({ opens, closes }) => opens <= now && now < closes);
  if (current) return { open: true, until: current.closes > now + 7 * DAY ? null : current.closes };
  return { open: false, until: spans.find(({ opens }) => opens > now)?.opens ?? null };
}
