/**
 * What shipped since the operator last checked in: each task whose build review was accepted, newest first.
 * A packet awaiting a decision is not shipped and stays out; accepting a packet lands its commit on the default branch.
 */

// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON read from the task store
type Json = any;

/** The task's accepted build time in epoch ms; 0 while its packet awaits a decision, or when it was returned. */
export function acceptedAt(task: Json): number {
  const review = task?.review;
  if (review?.decision?.action !== "accept") return 0;
  return Number.isFinite(review.decision.at) ? review.decision.at : Number.isFinite(review.at) ? review.at : 0;
}

/**
 * Accepted builds newer than `since` (epoch ms), newest first. Each entry names the task, the landed commit and the
 * packet's summary, so the check-in row links the commit and the review it came from.
 */
export function shippedSince(tasks: Json[] = [], since = 0): Json[] {
  return tasks.flatMap((task) => {
    const at = acceptedAt(task);
    if (!at || at <= since) return [];
    const review = task.review;
    return [{
      id: task.id,
      title: task.title,
      ...(task.priority ? { priority: task.priority } : {}),
      at,
      ...(review.decision.by ? { by: review.decision.by } : {}),
      ...(review.decision.note ? { note: review.decision.note } : {}),
      ...(review.commit ? { commit: review.commit } : {}),
      ...(review.branch ? { branch: review.branch } : {}),
      ...(review.files ? { files: review.files, insertions: review.insertions, deletions: review.deletions, more: review.more ?? 0 } : {}),
      ...(review.criteria ? { criteria: review.criteria } : {}),
      ...(review.check?.text ? { check: review.check.text } : {}),
    }];
  }).sort((a, b) => b.at - a.at);
}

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
