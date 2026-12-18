// Advisory path reservations between parallel lanes. An agent reserves a path glob, exclusive or shared, for a TTL;
// a second agent that asks for an overlapping reservation the first one conflicts with is refused, with the holder's
// address and the reason. An expired reservation stops blocking because every check reads the clock, so nobody has to
// release it. Advisory: nothing stops an edit to a reserved path; the refusal is the coordination.
import { randomUUID } from "node:crypto";

export const RESERVATION_MODES = ["exclusive", "shared"] as const;
export type ReservationMode = (typeof RESERVATION_MODES)[number];
export const RESERVATION_GLOB_MAX = 200;
export const RESERVATION_REASON_MAX = 300;
export const RESERVATION_TTL_DEFAULT_MS = 30 * 60_000;
export const RESERVATION_TTL_MAX_MS = 24 * 60 * 60_000;
export const RESERVATIONS_MAX = 200;

/** One stored reservation: the glob, who holds it (session address), why, and when it stops blocking. */
export interface Reservation {
  id: string;
  glob: string;
  mode: ReservationMode;
  holder: string;
  reason: string;
  createdAt: number;
  expiresAt: number;
}

export interface ReserveFields {
  glob: string;
  mode: ReservationMode;
  holder: string;
  reason: string;
  ttlMs?: number;
}

export class ReservationRefusedError extends Error {}

const GLOB_RE = /^[A-Za-z0-9._\-/*?{},\[\]!]+$/;
const HOLDER_RE = /^[a-z0-9-]{1,24}#[a-f0-9]{16}$/;
// The first segment with a wildcard ends the literal prefix; every path a glob matches starts with that prefix.
const WILDCARD = /[*?[{!]/;

/** A path glob: relative, segments non-empty, no "..", only the characters a repo path and a wildcard use. */
export function validGlob(glob: unknown): boolean {
  if (typeof glob !== "string" || glob.length === 0 || glob.length > RESERVATION_GLOB_MAX || !GLOB_RE.test(glob)) return false;
  return glob.split("/").every((segment) => segment !== "" && segment !== "..");
}

/** The whole segments of a glob before its first wildcard: every path the glob matches begins with them. */
export function literalPrefix(glob: string): string[] {
  const segments: string[] = [];
  for (const segment of glob.split("/")) {
    if (WILDCARD.test(segment)) break;
    segments.push(segment);
  }
  return segments;
}

/**
 * Whether two globs can match the same path. Sound: when their literal prefixes disagree at a segment, no path
 * matches both. It can say "overlap" for globs that never share a path (src/*.ts and src/lib/x.ts), which only
 * refuses an extra reservation; it never lets an overlap through.
 */
export function globsOverlap(a: string, b: string): boolean {
  const pa = literalPrefix(a);
  const pb = literalPrefix(b);
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n; i++) if (pa[i] !== pb[i]) return false;
  return true;
}

/** Reservations that still block at `now`. */
export const activeReservations = (list: Reservation[], now: number): Reservation[] => list.filter((r) => r.expiresAt > now);

/** Two reservations conflict when they are held by different sessions, overlap, and at least one is exclusive. */
export function reservationsConflict(a: Reservation, b: Reservation): boolean {
  return a.holder !== b.holder && (a.mode === "exclusive" || b.mode === "exclusive") && globsOverlap(a.glob, b.glob);
}

/** The reason a stored reservation is malformed, or null when it is well formed. */
export function reservationProblem(r: unknown): string | null {
  if (!r || typeof r !== "object") return "not an object";
  const x = r as Record<string, unknown>;
  if (typeof x.id !== "string" || !x.id) return "no id";
  if (!validGlob(x.glob)) return "glob is not a relative path glob";
  if (!(RESERVATION_MODES as readonly unknown[]).includes(x.mode)) return "mode is not exclusive or shared";
  if (typeof x.holder !== "string" || !HOLDER_RE.test(x.holder)) return "holder is not a session address";
  if (typeof x.reason !== "string" || !x.reason.trim() || x.reason.length > RESERVATION_REASON_MAX) return "reason is missing or too long";
  if (!Number.isFinite(x.createdAt) || !Number.isFinite(x.expiresAt) || (x.expiresAt as number) <= (x.createdAt as number)) return "times are not an interval";
  return null;
}

/**
 * Adds a reservation to the list after dropping expired ones. Refuses, naming the holder and reason of the first
 * active reservation it conflicts with, and writes nothing.
 */
export function reserveGlob(list: Reservation[], fields: ReserveFields, now: number) {
  if (!validGlob(fields.glob)) throw new Error(`glob ${JSON.stringify(fields.glob)} is not a relative path glob`);
  const ttl = fields.ttlMs ?? RESERVATION_TTL_DEFAULT_MS;
  if (!(ttl > 0) || ttl > RESERVATION_TTL_MAX_MS) throw new Error(`ttl must be at most ${RESERVATION_TTL_MAX_MS / 60_000} minutes`);
  const live = activeReservations(list, now);
  const candidate: Reservation = { id: randomUUID(), glob: fields.glob, mode: fields.mode, holder: fields.holder, reason: fields.reason, createdAt: now, expiresAt: now + ttl };
  const blocker = live.find((r) => reservationsConflict(r, candidate));
  if (blocker) {
    const until = new Date(blocker.expiresAt).toISOString();
    throw new ReservationRefusedError(`${candidate.glob} (${candidate.mode}) overlaps ${blocker.glob} (${blocker.mode}) held by ${blocker.holder} until ${until}: ${blocker.reason}`);
  }
  if (live.length >= RESERVATIONS_MAX) throw new Error(`the store holds ${RESERVATIONS_MAX} active reservations; release some first`);
  return { reservation: candidate, list: [...live, candidate] };
}

/** Drops an active reservation; only its holder may release it. Returns the list without it. */
export function releaseGlob(list: Reservation[], id: string, holder: string, now: number): Reservation[] {
  const live = activeReservations(list, now);
  const hit = live.find((r) => r.id === id);
  if (!hit) throw new Error(`no active reservation ${id}`);
  if (hit.holder !== holder) throw new Error(`reservation ${id} is held by ${hit.holder}, not ${holder}`);
  return live.filter((r) => r.id !== id);
}
