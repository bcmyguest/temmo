// Concurrency limits: the "concurrency" object and the "fallbacks" chain in defaults.json, read field by field.
// docs/configuration.md#concurrency names each key. A missing key keeps the behaviour from before the key existed (one
// factory run, three lanes, no team-run or start cap); an invalid one falls back to its default
// and is reported, so a typo never widens a limit. The runner applies them: lib/factory-tick.ts (factoryRuns),
// runner startPattern (teamRuns, lanes) and lib/start-queue.ts (starts).
import { autoDefaults, configDir } from "./config.ts";
import { formatHarnessModel, parseHarnessModel } from "./harness.ts";
import { configuredFallbacks } from "./pattern-runs.ts";
import { SPAWN_MAX_CHILDREN, SPAWN_MAX_DEPTH } from "./spawn.ts";
import { copyFileSync, constants, readFileSync } from "node:fs";
import path from "node:path";
import { withLockSync, writeFileAtomic } from "./store.ts";

export type Concurrency = {
  /** Factory runs unsettled at once. */
  factoryRuns: number;
  /** Team (pattern) runs unsettled at once in a project; null: no cap. */
  teamRuns: number | null;
  /** Feature lanes in one factory run. */
  lanes: number;
  /** Live sessions per "harness" or "harness:model"; a missing key has no cap. */
  starts: Record<string, number>;
};
export type ConcurrencyKey = keyof Concurrency;
/** A parsed "concurrency" value: the limits, the fields set validly, and one line per invalid field. */
export type ParsedConcurrency = { value: Concurrency; set: ConcurrencyKey[]; problems: string[] };

export const CONCURRENCY_DEFAULTS: Concurrency = { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} };
export const CONCURRENCY_RANGES = { factoryRuns: [1, 8], teamRuns: [1, 32], lanes: [1, 8], starts: [1, 32] } as const;
const KEYS = Object.keys(CONCURRENCY_DEFAULTS) as ConcurrencyKey[];

function inRange(value: unknown, [min, max]: readonly [number, number]): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/**
 * The limits a defaults.json "concurrency" value sets, each invalid field replaced by its default, and one problem line per
 * invalid field. `set` lists the fields the value set validly.
 */
export function parseConcurrency(raw: unknown): ParsedConcurrency {
  const value: Concurrency = { ...CONCURRENCY_DEFAULTS, starts: {} };
  const set: ConcurrencyKey[] = [];
  const problems: string[] = [];
  if (raw === undefined || raw === null) return { value, set, problems };
  if (typeof raw !== "object" || Array.isArray(raw)) return { value, set, problems: ["concurrency must be an object"] };
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) if (!KEYS.includes(key as ConcurrencyKey)) problems.push(`concurrency.${key} is not a known limit`);
  for (const key of ["factoryRuns", "lanes"] as const) {
    if (given[key] === undefined) continue;
    const [min, max] = CONCURRENCY_RANGES[key];
    if (inRange(given[key], CONCURRENCY_RANGES[key])) { value[key] = given[key]; set.push(key); } else problems.push(`concurrency.${key} must be a whole number from ${min} to ${max}`);
  }
  if (given.teamRuns !== undefined) {
    const [min, max] = CONCURRENCY_RANGES.teamRuns;
    if (given.teamRuns === null || inRange(given.teamRuns, CONCURRENCY_RANGES.teamRuns)) { value.teamRuns = given.teamRuns; set.push("teamRuns"); }
    else problems.push(`concurrency.teamRuns must be null (no cap) or a whole number from ${min} to ${max}`);
  }
  if (given.starts !== undefined) {
    if (!given.starts || typeof given.starts !== "object" || Array.isArray(given.starts)) problems.push("concurrency.starts must map harness or harness:model to a number");
    else {
      const [min, max] = CONCURRENCY_RANGES.starts;
      for (const [label, limit] of Object.entries(given.starts)) {
        const parsed = parseHarnessModel(label);
        if (!parsed) problems.push(`concurrency.starts "${label}" is not a harness or harness:model`);
        else if (!inRange(limit, CONCURRENCY_RANGES.starts)) problems.push(`concurrency.starts "${label}" must be a whole number from ${min} to ${max}`);
        else value.starts[formatHarnessModel(parsed)] = limit;
      }
      if (Object.keys(value.starts).length) set.push("starts");
    }
  }
  return { value, set, problems };
}

/** The problem lines of a defaults.json "fallbacks" value: each entry must be a harness or harness:model, as roleChain reads it. */
export function fallbackProblems(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return ["fallbacks must be a list of harness or harness:model"];
  return raw.flatMap((item, index) => {
    return parseHarnessModel(item) ? [] : [`fallbacks[${index}] ${JSON.stringify(item)} is not a harness or harness:model`];
  });
}

/** The configured limits, with today's defaults for anything missing or invalid. */
export function concurrencyLimits(env: NodeJS.ProcessEnv = process.env): Concurrency {
  return parseConcurrency(autoDefaults(env)?.concurrency).value;
}

/** The factory pattern's roles whose count is the lane count: the lanes and the child feature run each lane calls. */
const LANE_ROLES = new Set(["lane", "feature"]);

/** The pattern to run: the factory's lane and feature roles take concurrency.lanes (default 3, the built-in team file's count). */
export function lanesFor<P extends { name: string; roles: { id: string; count?: number }[] }>(pattern: P, env: NodeJS.ProcessEnv = process.env): P {
  if (pattern.name !== "factory") return pattern;
  const { lanes } = concurrencyLimits(env);
  return { ...pattern, roles: pattern.roles.map((role) => (LANE_ROLES.has(role.id) ? { ...role, count: lanes } : role)) };
}

/** What the Concurrency sheet shows: every limit and where it came from. */
export function concurrencyView(env: NodeJS.ProcessEnv = process.env) {
  const defaults = autoDefaults(env);
  const { value, set, problems } = parseConcurrency(defaults?.concurrency);
  return {
    file: path.join(configDir(env), "defaults.json"),
    exists: defaults !== null,
    limits: value,
    set,
    spawn: { children: SPAWN_MAX_CHILDREN, depth: SPAWN_MAX_DEPTH },
    problems: [...problems, ...fallbackProblems(defaults?.fallbacks)],
  };
}

/** A refused concurrency write: status is the HTTP status, problems the parse lines when the value was invalid. */
export class ConcurrencyWriteError extends Error {
  status: number;
  problems: string[];
  constructor(status: number, message: string, problems: string[] = []) {
    super(message);
    this.status = status;
    this.problems = problems;
  }
}

/** What writeConcurrency did: the file, its backup (null when it created the file), and the value now under "concurrency". */
export type ConcurrencyWrite = { file: string; backup: string | null; concurrency: Partial<Concurrency> };

/** Copies file to <file>.bak-<unix seconds>, or .bak-<unix seconds>-<n> when that name is taken; returns the backup path. */
function backup(file: string, now: number): string {
  const stamp = Math.floor(now / 1000);
  for (let n = 0; ; n++) {
    const target = `${file}.bak-${stamp}${n ? "-" + n : ""}`;
    try {
      copyFileSync(file, target, constants.COPYFILE_EXCL);
      return target;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

type KeyWrite = { file: string; backup: string | null };
type KeyOfDefaults = "concurrency" | "fallbacks" | "previews" | "autoMerge" | "hostStarts" | "limitAction";
// Only the concurrency merge writes through a function, of the limits the key already holds.
type KeyWriter = (current: Record<string, unknown>) => Partial<Concurrency>;

/**
 * The held core of replaceKey: reads defaults.json at `file`, refuses a file that is not a JSON object (a rewrite
 * would drop whatever it holds), backs the old file up, and lands the new one through a temp file and a rename.
 * `apply` maps the parsed file to what it becomes; a missing file needs no backup. Returns the backup path, or
 * null when the file did not exist. Callers must hold the file's lock: replaceKey is the version that takes it.
 */
function rewriteDefaultsHeld(file: string, apply: (current: Record<string, unknown>) => Record<string, unknown>, now: number): string | null {
  let text: string | null = null;
  try { text = readFileSync(file, "utf8"); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
  let current: Record<string, unknown> = {};
  if (text !== null) {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ConcurrencyWriteError(409, `${file} is not a JSON object; fix it by hand first`);
    current = parsed as Record<string, unknown>;
  }
  const saved = text === null ? null : backup(file, now);
  writeFileAtomic(file, JSON.stringify(apply(current), null, 2) + "\n");
  return saved;
}

/**
 * Replaces one key of defaults.json, leaving every other key as it was; see writeConcurrency. The value may be a
 * function of the whole file, so a write can merge into what the key already holds (mergeConcurrency).
 */
function replaceKey(key: KeyOfDefaults, value: KeyWriter, env: NodeJS.ProcessEnv, now: number): KeyWrite;
function replaceKey(key: KeyOfDefaults, value: unknown, env: NodeJS.ProcessEnv, now: number): KeyWrite;
function replaceKey(key: KeyOfDefaults, value: unknown, env: NodeJS.ProcessEnv, now: number): KeyWrite {
  const file = path.join(configDir(env), "defaults.json");
  const locked = withLockSync(file, () => rewriteDefaultsHeld(file, (current) => {
    const next = typeof value === "function" ? (value as KeyWriter)(current) : value;
    return { ...current, [key]: next };
  }, now));
  if (!locked.locked) throw new ConcurrencyWriteError(409, `${file} is busy; retry`);
  return { file, backup: locked.value };
}

/**
 * Replaces several keys of defaults.json at once, for a caller that already holds the file's lock (temmo phone's
 * setPhoneOrigin): the same rules replaceKey enforces — a file that is not a JSON object is refused, the old file
 * is backed up, and the new one lands atomically. A null value removes that key. Returns the backup path, or null
 * when the file did not exist.
 */
export function replaceKeysUnlocked(file: string, changes: Record<string, unknown>, now = Date.now()): string | null {
  return rewriteDefaultsHeld(file, (current) => {
    const next = { ...current };
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    return next;
  }, now);
}

/**
 * Replaces the "concurrency" key of defaults.json with raw, leaving every other key as it was. raw must parse with no
 * problem; only the fields it sets are written. The old file is copied to <file>.bak-<unix seconds> first, and the new one
 * lands through a temp file and a rename under the file's lock. A missing defaults.json is created and needs no backup;
 * one that is not a JSON object is refused, since rewriting it would drop whatever it holds.
 */
export function writeConcurrency(raw: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): ConcurrencyWrite {
  const { value, set, problems } = parseConcurrency(raw);
  if (raw === undefined || raw === null || problems.length) throw new ConcurrencyWriteError(400, problems.length ? "defaults.json was not changed: " + problems.join("; ") : "concurrency must be an object", problems);
  const concurrency = Object.fromEntries(set.map((key) => [key, value[key]])) as Partial<Concurrency>;
  const { file, backup: saved } = replaceKey("concurrency", concurrency, env, now);
  return { file, backup: saved, concurrency };
}

/**
 * Merges a partial limit change into the "concurrency" key defaults.json already holds, under the file's lock, so two
 * operators saving at once each keep the limit the other set instead of the later write replacing the whole key.
 * A null factoryRuns or lanes removes that key so its default applies; a null teamRuns is no cap; starts replaces the
 * whole map. Every other key of defaults.json is left as it was, and the old file is backed up as writeConcurrency does.
 */
export function mergeConcurrency(raw: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): ConcurrencyWrite {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConcurrencyWriteError(400, "defaults.json was not changed: concurrency must be an object");
  const given = raw as Record<string, unknown>;
  // A null factoryRuns, lanes or teamRuns is a removal or "no cap", which parseConcurrency does not take; it checks
  // every value that is not null, with the same problem lines the replacing write gives.
  const values = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null));
  const { value: parsed, problems } = parseConcurrency(values);
  if (given.starts === null) problems.push("concurrency.starts must map harness or harness:model to a number");
  if (problems.length) throw new ConcurrencyWriteError(400, "defaults.json was not changed: " + problems.join("; "), problems);
  let merged: Partial<Concurrency> = {};
  const { file, backup: saved } = replaceKey("concurrency", (current) => {
    const stored = current.concurrency;
    merged = { ...(stored !== null && typeof stored === "object" && !Array.isArray(stored) ? stored : {}) };
    for (const key of ["factoryRuns", "lanes"] as const) {
      if (given[key] === undefined) continue;
      if (given[key] === null) delete merged[key];
      else merged[key] = parsed[key];
    }
    if (given.teamRuns !== undefined) merged.teamRuns = parsed.teamRuns;
    if (given.starts !== undefined) merged.starts = parsed.starts;
    return merged;
  }, env, now);
  return { file, backup: saved, concurrency: merged };
}

/** What writeFallbacks did: the file, its backup (null when it created the file), and the list now under "fallbacks". */
export type FallbacksWrite = { file: string; backup: string | null; fallbacks: string[] };

/**
 * Replaces the "fallbacks" key of defaults.json with raw, a list of harness or harness:model labels in the order they are
 * tried. Anything else is refused with each bad entry named, and the file is left as it was. Each label is checked for shape
 * only (a known harness, and a model that is well formed as lib/harness.ts reads it), not that the model exists.
 */
export function writeFallbacks(raw: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): FallbacksWrite {
  const problems = Array.isArray(raw) ? fallbackProblems(raw) : ["fallbacks must be a list of harness or harness:model"];
  if (problems.length) throw new ConcurrencyWriteError(400, "defaults.json was not changed: " + problems.join("; "), problems);
  const fallbacks = (raw as unknown[]).map(String);
  const { file, backup: saved } = replaceKey("fallbacks", fallbacks, env, now);
  return { file, backup: saved, fallbacks };
}

/** The Settings page's view of the fallbacks: the file, the list in order, and any entry in defaults.json that is not one. */
export function fallbacksView(env: NodeJS.ProcessEnv = process.env) {
  const defaults = autoDefaults(env);
  return {
    file: path.join(configDir(env), "defaults.json"),
    exists: defaults !== null,
    fallbacks: configuredFallbacks(env),
    problems: fallbackProblems(defaults?.fallbacks),
  };
}

/** Turns dev server previews (docs/previews.md) on or off: replaces only the "previews" key of defaults.json. */
export function writePreviews(on: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): KeyWrite {
  if (typeof on !== "boolean") throw new ConcurrencyWriteError(400, "previews must be true or false");
  return replaceKey("previews", on, env, now);
}

/** Turns auto-merge (lib/forge.ts forgeEnabled) on or off: replaces only the "autoMerge" key of defaults.json. */
export function writeAutoMerge(on: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): KeyWrite {
  if (typeof on !== "boolean") throw new ConcurrencyWriteError(400, "autoMerge must be true or false");
  return replaceKey("autoMerge", on, env, now);
}

/** Lets a start run on this machine when no sandbox is usable (lib/config.ts hostStartsAllowed), or not: replaces only the "hostStarts" key. */
export function writeHostStarts(on: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): KeyWrite {
  if (typeof on !== "boolean") throw new ConcurrencyWriteError(400, "hostStarts must be true or false");
  return replaceKey("hostStarts", on, env, now);
}

/** What a usage limit does when it hits: defaults.json "limitAction", "replace" (start the fallback, today's behaviour) or "wait" (store a plan and continue at the reset); anything else is "replace". */
export function limitAction(env: NodeJS.ProcessEnv = process.env): "replace" | "wait" {
  return autoDefaults(env)?.limitAction === "wait" ? "wait" : "replace";
}

/** Chooses what a usage limit does when it hits: replaces only the "limitAction" key of defaults.json, "replace" or "wait". */
export function writeLimitAction(raw: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): KeyWrite {
  if (raw !== "replace" && raw !== "wait") throw new ConcurrencyWriteError(400, 'limitAction must be "replace" or "wait"');
  return replaceKey("limitAction", raw, env, now);
}
