// The operator's follow-ups in a comparison (lib/compare-follow-ups.ts): who got which, what a queue edit changes, and what
// the blind reviewer reads about them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { taskFile } from "../lib/attempt-review.ts";
import { changeFollowUp, noteFollowUp } from "../lib/compare-follow-ups.ts";
import { changeComparison, readComparison, writeComparison } from "../lib/comparison.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { followUpWaits, unevenLine, waitingFollowUp } from "../web/lib/follow-ups.ts";
import { tempDir } from "./helpers/tmp.mjs";

const THREAD = "th_00000000000000ee";
const at = (n) => "claude#" + String(n || 9).repeat(16);
const copy = (id, n) => ({ id, time: 1, topic: "t", message: JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "claude", toSession: at(n).slice(7), body: "x" }) });

/** Two attempts, a reviewer and a session outside the comparison, all on record. */
function world(t) {
  const cfg = { stateDir: tempDir(t, "temmo-follow-up-"), project: "p" };
  const own = (n, fields = {}) => writeOwned(cfg, { v: 1, address: at(n), peer: "claude", harness: "claude", label: at(n).slice(7), session: at(n).slice(7), project: "p", cwd: "/tmp", attempt: { of: THREAD, n }, status: "idle", approvals: [], ...fields });
  for (const n of [0, 1, 2]) own(n);
  own(5, { attempt: undefined });
  const attempts = [1, 2].map((n) => ({ n, harness: "claude", name: "Claude " + n, branch: "compare/00000000-" + n, state: "started" }));
  writeComparison(cfg, { v: 1, thread: THREAD, project: "p", prompt: "Make it fast", base: "b", from: "main", createdAt: 1, attempts });
  return { cfg, own, held: () => (readComparison(cfg, THREAD).followUps ?? []).map(({ text, to }) => [text, to.map((item) => item.n)]) };
}

test("a follow-up is kept with the attempts that got it, and nobody else's messages are", (t) => {
  const { cfg, own, held } = world(t);
  noteFollowUp(cfg, [copy("11", 1), copy("12", 2)], "Keep it small", 10);
  noteFollowUp(cfg, [copy("13", 2)], "Add a test", 20);
  noteFollowUp(cfg, [copy("14", 0)], "To the reviewer", 30);
  noteFollowUp(cfg, [copy("15", 5)], "To another session", 30);
  assert.deepEqual(held(), [["Keep it small", [1, 2]], ["Add a test", [2]]]);
  own(1, { status: "ended", replacedBy: at(7) });
  own(7, { attempt: undefined });
  noteFollowUp(cfg, [copy("16", 7)], "After a move to another model", 40);
  assert.deepEqual(held().at(-1), ["After a move to another model", [1]]);
  changeComparison(cfg, THREAD, (saved) => { saved.kept = { n: 2, at: 50 }; });
  noteFollowUp(cfg, [copy("17", 2)], "Work after the choice", 60);
  assert.equal(held().length, 3);
});

test("a queued copy that is edited or cancelled counts as what its agent got", (t) => {
  const { cfg, held } = world(t);
  noteFollowUp(cfg, [copy("11", 1), copy("12", 2)], "Keep it small", 10);
  changeFollowUp(cfg, at(2), "12", { urgent: true });
  assert.deepEqual(held(), [["Keep it small", [1, 2]]]);
  changeFollowUp(cfg, at(2), "12", { body: "Keep it tiny" });
  assert.deepEqual(held(), [["Keep it small", [1]], ["Keep it tiny", [2]]]);
  changeFollowUp(cfg, at(1), "11", { cancelled: true });
  assert.deepEqual(held(), [["Keep it tiny", [2]]]);
});

test("the reviewer reads every follow-up in order, by letter and without names", () => {
  const to = (...ns) => ns.map((n) => ({ n, id: "1" }));
  const followUps = [
    { at: 1, text: "Keep it small", to: to(1, 2, 3) },
    { at: 2, text: "Claude 2, add a test", to: to(2) },
    { at: 3, text: "Look at this", to: to(1, 3), image: true },
    { at: 4, text: "For one that failed", to: to(4) },
  ];
  const text = taskFile("Make it fast, Codex", followUps, [2, 1, 3], ["Claude 2"]);
  assert.equal(text, `Make it fast, [agent]

---
The person who gave the task sent these follow-ups while the work went on, in this order.

Follow-up 1, sent to all changes:
Keep it small

Follow-up 2, sent only to A (not to B or C):
[agent], add a test

Follow-up 3, sent only to B and C (not to A), with an image that is not included here:
Look at this
`);
  assert.equal(taskFile("Make it fast", undefined, [1, 2], []), "Make it fast");
  assert.equal(taskFile("Make it fast", [followUps[3]], [1, 2], []), "Make it fast");
});

test("Compare names who got a follow-up only when it was not everybody", () => {
  const attempts = [[1, "Claude"], [2, "Codex"]].map(([n, name]) => ({ n, name, phase: "finished" }));
  const item = (text, ...ns) => ({ at: 1, text, to: ns.map((n) => ({ n, id: "1" })) });
  const line = (...followUps) => unevenLine(followUps, attempts);
  assert.equal(unevenLine(undefined, attempts), "");
  assert.equal(line(item("Keep it small", 1, 2)), "");
  assert.equal(line(item("Keep it small", 1, 2), item("Add a\n test", 2)), "Only Codex got the follow-up “Add a test”.");
  assert.equal(line(item("Add a test", 2), item("Use an index", 1)), "Only Codex got the follow-up “Add a test”, only Claude “Use an index”.");
  assert.equal(line(item("a", 2), item("b", 2), item("c", 1)), "Not every agent got the same follow-ups: Claude got 1, Codex got 2.");
  assert.equal(line(item("x".repeat(90), 1)), `Only Claude got the follow-up “${"x".repeat(59)}…”.`);
  assert.equal(line(item("", 1)), "Only Claude got the follow-up with an image.");
  assert.equal(line(item("For one not compared", 3)), "");
});

test("Compare says it returns until the first agent starts on the follow-up", () => {
  const sent = (...at) => ({ stopped: true, followUps: [{ at: 10, text: "More", to: [{ n: 1, id: "1" }, { n: 2, id: "2" }] }], attempts: at.map((when, index) => ({ n: index + 1, name: ["Claude", "Codex"][index], session: "s", open: true, at: when })) });
  assert.equal(waitingFollowUp(sent(5, 5)), "Follow-up sent to all agents. Compare returns when the agents stop.");
  assert.deepEqual([waitingFollowUp(sent(20, 5)), followUpWaits(sent(20, 5))], [null, true]);
  assert.equal(followUpWaits(sent(20, 20)), false);
  assert.equal(followUpWaits({ ...sent(5, 5), kept: { n: 1, at: 11 } }), false);
  assert.equal(waitingFollowUp({ ...sent(5, 5), followUps: undefined }), null);
});
