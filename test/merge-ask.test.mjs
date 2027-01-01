// A PR whose Merge question waits in Decisions reads the same on the PR page, and the page never merges past the answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeAsk, sweepAskName } from "../lib/merge-ask.ts";
import { approveAndLand, prRows } from "../lib/pr-flow.ts";

const SHA = "a".repeat(40), OLD = "b".repeat(40);
const pr = { number: 9, title: "t", url: "u", headRefName: "team/x", headRefOid: SHA, additions: 1, deletions: 0, state: "OPEN", statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] };
const asked = (answer, { by = "merge-sweep", sha = SHA, number = 9, ...more } = {}) => ({ id: "build-a", status: "in-progress", question: { by, text: `${sweepAskName(number, sha)} It touches ui.`, ...(answer ? { answer: { text: answer } } : {}) }, ...more });
const accepted = { review: { branch: "team/x", commit: SHA, decision: { action: "accept" } } };
const row = task => prRows([pr], [task], false)[0];
const mergesOf = async task => {
  const merges = [];
  const run = async (_file, argv) => {
    if (argv[1] === "view") return { status: 0, stdout: JSON.stringify(pr), stderr: "" };
    merges.push(argv);
    return { status: 0, stdout: "", stderr: "" };
  };
  const error = await approveAndLand({ run, cwd: "/repo" }, 9, SHA, [task], {}, {}, true).then(() => "", err => err.message);
  return { merges: merges.length, error };
};

test("the sweep's Merge question approves the PR on the page, and the question's answer decides it", async () => {
  for (const [answer, ask, reason] of [[undefined, "waiting", "your answer to Merge in Decisions is needed"], ["Hold", "hold", "you answered Hold in Decisions"], ["Merge", "merge", "you answered Merge in Decisions, and the factory merges it"]]) {
    const shown = row(asked(answer));
    assert.deepEqual([shown.approved, shown.ask, shown.task, shown.refusals.direct], [true, ask, "build-a", [reason]]);
    assert.deepEqual(await mergesOf(asked(answer)), { merges: 0, error: reason });
  }
});

test("an accepted review still waits for the question, and merges from the page once it is answered Merge", async () => {
  assert.deepEqual(row(asked(undefined, accepted)).refusals.direct, ["your answer to Merge in Decisions is needed"]);
  assert.equal((await mergesOf(asked("Hold", accepted))).merges, 0);
  assert.deepEqual(row(asked("Merge", accepted)).refusals.direct, []);
  assert.deepEqual(await mergesOf(asked("Merge", accepted)), { merges: 1, error: "" });
});

test("only the factory's own question about this PR at this head counts, and only while Decisions can show it", () => {
  for (const other of [asked(undefined, { by: "claude#1234" }), asked(undefined, { sha: OLD }), asked(undefined, { number: 99 }), asked(undefined, { status: "done" })]) {
    const shown = row(other);
    assert.deepEqual([shown.approved, "ask" in shown, shown.refusals.direct], [false, false, ["the PR head is not approved"]]);
  }
});

test("a high-risk hold asked by land reads the same", () => {
  const held = { id: "build-a", question: { by: "land", text: "Merge #9? risk high: auth", at: 1 }, progress: [{ text: `merge held #9 at ${SHA}: waits for the operator`, at: 2 }] };
  assert.equal(mergeAsk(held, 9, SHA), "waiting");
  assert.equal(row(held).ask, "waiting");
});
