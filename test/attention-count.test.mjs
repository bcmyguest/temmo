// One attention count: open approvals and unanswered questions, with a crashed run shown as Failed rather than counted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionCount, isCrashed } from "../web/lib/attention.js";
import { needsYou, threadGroups } from "../web/lib/thread-groups.ts";

const NOW = 1_800_000_000_000;
// The fixture: 2 questions, 1 approval, and 1 crashed run that still holds an approval it never answered.
const questionA = { id: "claude#00000000000000a1", online: true, pending: [{ kind: "Question", blocking: true }, { kind: "Question", blocking: false }] };
const approverB = { id: "codex#00000000000000b2", online: true, pending: [{ kind: "Approval", blocking: true }] };
const crashed = { id: "claude#00000000000000c3", online: false, offlineReason: "exited", pending: [{ kind: "Approval", blocking: true }] };
const agents = [questionA, approverB, crashed];

test("a crashed run has a crash reason and is not counted as needing the operator", () => {
  assert.equal(isCrashed(crashed), true);
  assert.equal(isCrashed({ id: "codex#00000000000000d4", online: false }), false, "offline with no reason is not a crash");
  assert.equal(isCrashed(questionA), false);
  assert.equal(needsYou(crashed, [], NOW), false);
});

test("the fixture counts 3: two questions and one approval, the crashed run left out", () => {
  assert.equal(attentionCount(agents, NOW), 3);
});

test("an expired pending item is not counted, and a waiting session with no pending item counts once", () => {
  const expired = { id: "claude#00000000000000e5", online: true, pending: [{ blocking: true, expiresAt: NOW - 1 }] };
  const asking = { id: "claude#00000000000000f6", online: true, waiting: true };
  assert.equal(attentionCount([expired], NOW), 0);
  assert.equal(attentionCount([asking], NOW), 1);
});

test("a removed session (gone) is not counted", () => {
  assert.equal(attentionCount([{ ...approverB, gone: true }], NOW), 0);
});

test("a thread holding a crashed run shows Failed with its reason, and never sits in Needs you", () => {
  const groups = threadGroups([{ id: "th_crash", sessions: [crashed.id] }], [crashed], NOW);
  assert.deepEqual(groups.waiting, []);
  const row = Object.values(groups).flat().find(item => item.id === "th_crash");
  assert.equal(row.failed, "exited");
  assert.notEqual(row.shown, "waiting");
});

test("an unanswered task question counts once, by its asker or its owner, and not when that session crashed", () => {
  const owner = { id: "claude#00000000000000g7", online: true };
  assert.equal(attentionCount([questionA, owner], NOW, [{ by: questionA.id, owner: owner.id }]), 2 + 1, "one task question, asked by a live session");
  assert.equal(attentionCount([owner], NOW, [{ by: crashed.id, owner: owner.id }]), 1, "owner alone still counts it");
  assert.equal(attentionCount([crashed], NOW, [{ by: crashed.id, owner: crashed.id }]), 0, "a crashed session's task question is not counted");
});
