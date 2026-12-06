import assert from "node:assert/strict";
import { test } from "node:test";
import { PENDING_MAX, markSeen, pendingAt } from "../lib/shipped.ts";

const sha = n => n.toString(16).padStart(40, "0");
const accepted = (n, at) => ({ id: "t" + n, review: { commit: sha(n), at, decision: { action: "accept", at } } });

test("Mark seen keeps only accepted, unlanded commits from before it, newest first and bounded", () => {
  const tasks = [
    accepted(1, 10), accepted(2, 20), accepted(3, 99),
    { id: "returned", review: { commit: sha(4), at: 5, decision: { action: "return", at: 5 } } },
    { id: "awaiting", review: { commit: sha(5), at: 5 } },
  ];
  const doc = { tasks };
  markSeen(doc, { at: 50, landed: commit => commit === sha(1) });
  assert.deepEqual([...pendingAt(doc)], [sha(2)], "landed, later, returned and undecided builds are not pending");
  markSeen(doc, { at: 50, landed: () => true });
  assert.equal(doc.seen.shipped.pending, undefined, "nothing pending once everything has landed");

  const many = { tasks: Array.from({ length: PENDING_MAX + 5 }, (_, i) => accepted(i + 1, i + 1)) };
  markSeen(many, { at: 1e9, landed: () => false });
  const kept = pendingAt(many);
  assert.equal(kept.size, PENDING_MAX);
  assert.ok(kept.has(sha(PENDING_MAX + 5)) && !kept.has(sha(1)), "the newest acceptances are kept");
});
