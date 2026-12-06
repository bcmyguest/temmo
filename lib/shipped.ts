/**
 * The check-in moment: when the operator last looked at what shipped, stored as the task document's `seen.shipped`.
 * Which builds count (accepted, with the commit on origin/main) is web/server/shipped.ts.
 */

// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON read from the task store
type Json = any;

/** When the operator last checked in (epoch ms); 0 when they never have, so every accepted build counts. */
export function seenAt(doc: Json): number {
  const at = doc?.seen?.shipped?.at;
  return Number.isFinite(at) ? at : 0;
}

/** Records the check-in on the store document so the next one counts only builds accepted after it. */
export function markSeen(doc: Json, { by, at }: { by?: string; at: number }): Json {
  const entry = { at, ...(by ? { by } : {}) };
  doc.seen = { ...doc.seen, shipped: entry };
  return entry;
}
