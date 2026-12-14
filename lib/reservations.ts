/**
 * Advisory path reservations between parallel agents (docs/tasks.md#path-reservations). An agent reserves a path glob
 * before it edits it; an overlapping exclusive reservation held by another session is refused with the holder's address
 * and the reason. Each reservation expires after its TTL, so nothing has to release a stale one. The store is one JSON
 * file per project under the data dir, written under its lock like the task store.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { appDir } from "./names.ts";
import { readJson, withLock, writeJson } from "./store.ts";

export const RESERVATION_MODES = ["exclusive", "shared"];
export const TTL_DEFAULT_MINUTES = 30;
export const TTL_MAX_MINUTES = 240;
export const GLOB_MAX = 200;
export const REASON_MAX = 200;
const MINUTE_MS = 60_000;
const GLOB_CHARS = /^[A-Za-z0-9._\-/*?[\]{},!@+~]+$/;
const WILDCARD = /[*?[\]{}!]/;

export type ReservationMode = "exclusive" | "shared";
export type Reservation = { id: string; holder: string; glob: string; mode: ReservationMode; reason: string; created: number; expires: number };
type ReservationDoc = { v: 1; reservations: Reservation[] };
type Caller = { project: string; peer: string; session: string };

export function reservationStoreFile(project: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(appDir("data", env), "reservations", `${project}.json`);
}

/** Null when the glob is a relative path pattern the store accepts; otherwise the reason it is refused. */
export function validGlob(glob: string): string | null {
  if (!glob) return "glob is required";
  if (glob.length > GLOB_MAX) return `glob is longer than ${GLOB_MAX} characters`;
  if (glob.startsWith("/")) return "glob must be relative to the repo root";
  if (glob.split("/").includes("..")) return "glob may not contain ..";
  if (!GLOB_CHARS.test(glob)) return "glob has characters a repo path can not contain";
  return null;
}

/**
 * Whether two globs can name the same path. Each glob's fixed leading segments (those before its first wildcard) must
 * agree over the shorter of the two. This is conservative: "lib/*.ts" and "lib/*.md" overlap, though no file matches both.
 */
export function globsOverlap(a: string, b: string): boolean {
  const fixed = (glob: string) => {
    const out: string[] = [];
    for (const segment of glob.split("/")) {
      if (segment === "" || segment === ".") continue;
      if (WILDCARD.test(segment)) break;
      out.push(segment);
    }
    return out;
  };
  const p = fixed(a);
  const q = fixed(b);
  const shared = Math.min(p.length, q.length);
  return p.slice(0, shared).every((segment, i) => segment === q[i]);
}

export function activeReservations(all: Reservation[], now: number): Reservation[] {
  return all.filter((r) => r.expires > now);
}

/** The reservation view agents see: the glob, mode, reason and expiry, with no holder (a task row names its owner). */
export function reservationView(r: Reservation) {
  return { glob: r.glob, mode: r.mode, reason: r.reason, expires: r.expires };
}

function readDoc(file: string): ReservationDoc {
  const doc = readJson<ReservationDoc>(file);
  return doc && Array.isArray(doc.reservations) ? doc : { v: 1, reservations: [] };
}

/** The reservations of a project that have not expired yet. */
export function readReservations(project: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): Reservation[] {
  return activeReservations(readDoc(reservationStoreFile(project, env)).reservations, now);
}

export type ReserveInput = { holder: string; glob: string; mode?: string; reason?: string; ttl_minutes?: number };

/**
 * Reserves a glob for a session. An overlapping reservation of another session refuses it when either side is exclusive;
 * two shared reservations overlap freely. A session's own reservation never conflicts; a repeat of the same glob refreshes it.
 */
export async function reserve(project: string, env: NodeJS.ProcessEnv, input: ReserveInput, now = Date.now()): Promise<Reservation> {
  const problem = validGlob(input.glob);
  if (problem) throw new Error(problem);
  const mode = input.mode ?? "exclusive";
  if (!RESERVATION_MODES.includes(mode)) throw new Error(`mode must be exclusive or shared`);
  const ttl = input.ttl_minutes ?? TTL_DEFAULT_MINUTES;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > TTL_MAX_MINUTES) throw new Error(`ttl_minutes must be a whole number from 1 to ${TTL_MAX_MINUTES}`);
  const reason = (input.reason ?? "").trim();
  if (reason.length > REASON_MAX) throw new Error(`reason is longer than ${REASON_MAX} characters`);
  const file = reservationStoreFile(project, env);
  const locked = await withLock(file, async () => {
    const active = activeReservations(readDoc(file).reservations, now);
    const other = active.find((r) => r.holder !== input.holder && globsOverlap(r.glob, input.glob)
      && (mode === "exclusive" || r.mode === "exclusive"));
    if (other) {
      const until = new Date(other.expires).toISOString();
      throw new Error(`reservation refused: ${input.glob} overlaps ${other.glob} (${other.mode}) held by ${other.holder} until ${until}${other.reason ? `: ${other.reason}` : ""}`);
    }
    const reservation: Reservation = {
      id: randomUUID().slice(0, 8), holder: input.holder, glob: input.glob, mode: mode as ReservationMode, reason,
      created: now, expires: now + ttl * MINUTE_MS,
    };
    const kept = active.filter((r) => !(r.holder === input.holder && r.glob === input.glob));
    writeJson(file, { v: 1, reservations: [...kept, reservation] } satisfies ReservationDoc, { indent: 2 });
    return reservation;
  });
  if (!locked.locked) throw new Error("reservation store is busy; retry");
  return locked.value;
}

/** Drops the holder's reservations of exactly this glob; another session's reservation is never touched. */
export async function release(project: string, env: NodeJS.ProcessEnv, input: { holder: string; glob: string }, now = Date.now()): Promise<{ released: number }> {
  const file = reservationStoreFile(project, env);
  const locked = await withLock(file, async () => {
    const active = activeReservations(readDoc(file).reservations, now);
    const mine = active.filter((r) => r.holder === input.holder && r.glob === input.glob);
    writeJson(file, { v: 1, reservations: active.filter((r) => !mine.includes(r)) } satisfies ReservationDoc, { indent: 2 });
    return { released: mine.length };
  });
  if (!locked.locked) throw new Error("reservation store is busy; retry");
  return locked.value;
}

/** The MCP and bus handler for reserve_paths: the caller's address is the holder. */
export async function reserveForCaller(caller: Caller, args: Record<string, unknown>, env: NodeJS.ProcessEnv, now = Date.now()) {
  const reservation = await reserve(caller.project, env, {
    holder: `${caller.peer}#${caller.session}`,
    glob: String(args.glob ?? ""),
    mode: args.mode as string | undefined,
    reason: args.reason as string | undefined,
    ttl_minutes: args.ttl_minutes as number | undefined,
  }, now);
  return { reservation: reservationView(reservation) };
}

/** The MCP and bus handler for release_paths. */
export async function releaseForCaller(caller: Caller, args: Record<string, unknown>, env: NodeJS.ProcessEnv, now = Date.now()) {
  return release(caller.project, env, { holder: `${caller.peer}#${caller.session}`, glob: String(args.glob ?? "") }, now);
}
