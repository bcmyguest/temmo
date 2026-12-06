/**
 * The check-in moment: when the operator last looked at what shipped, stored as the task document's `seen.shipped`.
 * Which builds count (accepted, with the commit on origin/main) is web/server/shipped.ts.
 */

import { COMMIT_ID } from "./build-review.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON read from the task store
type Json = any;

/** At most this many accepted-but-unlanded commits are kept across a check-in; the newest acceptances win. */
export const PENDING_MAX = 200;

/** When the operator last checked in (epoch ms); 0 when they never have, so every accepted build counts. */
export function seenAt(doc: Json): number {
  const at = doc?.seen?.shipped?.at;
  return Number.isFinite(at) ? at : 0;
}

/** Commits accepted at or before the check-in that had not reached origin/main then; they count once they land. */
export function pendingAt(doc: Json): Set<string> {
  const pending = doc?.seen?.shipped?.pending;
  return new Set(Array.isArray(pending) ? pending.filter((commit: unknown) => typeof commit === "string") : []);
}

/** When a review packet was accepted (epoch ms), or 0 when it is not an accepted packet with a commit id. */
export function acceptedAt(review: Json): number {
  if (!COMMIT_ID.test(review?.commit) || review.decision?.action !== "accept") return 0;
  if (Number.isFinite(review.decision.at)) return review.decision.at;
  return Number.isFinite(review.at) ? review.at : 0;
}

/**
 * Records the check-in on the store document so the next one counts only builds accepted after it. `landed` says
 * whether a commit is on origin/main now; builds accepted by then whose commit has not landed are kept as `pending`,
 * so a build accepted, marked seen and then landed still shows. Without `landed` every accepted build counts as seen.
 */
export function markSeen(doc: Json, { by, at, landed }: { by?: string; at: number; landed?: (commit: string) => boolean }): Json {
  const pending = landed ? (doc.tasks ?? [])
    .flatMap((task: Json) => {
      const accepted = acceptedAt(task?.review);
      return accepted && accepted <= at && !landed(task.review.commit) ? [{ commit: task.review.commit as string, accepted }] : [];
    })
    .sort((a: Json, b: Json) => b.accepted - a.accepted)
    .slice(0, PENDING_MAX)
    .map((item: Json) => item.commit) : [];
  const entry = { at, ...(by ? { by } : {}), ...(pending.length ? { pending: [...new Set(pending)] } : {}) };
  doc.seen = { ...doc.seen, shipped: entry };
  return entry;
}
