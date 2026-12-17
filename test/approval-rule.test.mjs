import assert from "node:assert/strict";
import { test } from "node:test";
import { approvedAt, headApproval } from "../lib/approval.ts";
import { LandRefused, hostLand, mergePr } from "../lib/land.ts";
import { forgePrOf } from "../lib/pr-flow.ts";

// F5 of docs/code-landing.md: one approval rule for the merge sweep, the forge path and mergePr. A head is approved by a
// reviewer of its run writing "approved <sha>", or by the operator accepting the build review at that exact commit.
const SHA = "a".repeat(40);
const PUSHED = "b".repeat(40);
const REVIEWER = "claude#r1";
const reviewers = new Set([REVIEWER]);
const at = (sha, branch = "team/x") => ({ sha, branch });
const byReviewer = (sha) => ({ id: "t1", progress: [{ by: REVIEWER, text: `approved ${sha}` }] });
const byOperator = (sha, by = "operator:me") => ({ id: "t2", review: { branch: "team/x", commit: sha, decision: { action: "accept", at: 1, by } } });

test("the run's reviewer and the operator approve the head they looked at; anyone else does not", () => {
  assert.equal(headApproval([byReviewer(SHA)], at(SHA), reviewers)?.id, "t1");
  assert.equal(headApproval([byOperator(SHA)], at(SHA), reviewers)?.id, "t2");
  assert.equal(headApproval([byOperator(SHA, "operator")], at(SHA), new Set())?.id, "t2");
  assert.equal(headApproval([{ id: "t3", progress: [{ by: "claude#e1", text: `approved ${SHA}` }] }], at(SHA), reviewers), undefined);
  assert.equal(headApproval([byOperator(SHA, "claude#e1")], at(SHA), reviewers), undefined);
  assert.equal(headApproval([byOperator(SHA)], at(SHA, "team/other"), reviewers), undefined);
  assert.equal(headApproval([{ id: "t4", review: { commit: SHA, decision: { action: "return", by: "operator" } } }], at(SHA), reviewers), undefined);
});

test("an approval does not carry to a head pushed after it", () => {
  assert.equal(approvedAt([byReviewer(SHA)], at(PUSHED), reviewers), false);
  assert.equal(approvedAt([byOperator(SHA)], at(PUSHED), reviewers), false);
});

test("a restack the sweep carried keeps the approval; a dropped one loses it", () => {
  const carried = [byReviewer(SHA), { id: "t1", progress: [{ by: "merge-sweep", text: `restacked ${SHA} as ${PUSHED} after #1 merged: same patch` }] }];
  assert.equal(approvedAt(carried, at(PUSHED), reviewers, "merge-sweep"), true);
  const dropped = [byReviewer(PUSHED), { id: "t1", progress: [{ by: "merge-sweep", text: `dropped approval ${PUSHED} after #1 merged: conflict` }] }];
  assert.equal(approvedAt(dropped, at(PUSHED), reviewers, "merge-sweep"), false);
});

test("forgePrOf reads the same rule: the run's reviewer approves when its reviewers are given", () => {
  const pr = { number: 9, headRefName: "team/x", headRefOid: SHA, statusCheckRollup: [] };
  assert.equal(forgePrOf(pr, [{ ...byReviewer(SHA), risk: "low" }]).approved, false);
  assert.equal(forgePrOf(pr, [{ ...byReviewer(SHA), risk: "low" }], () => reviewers).approved, true);
  assert.equal(forgePrOf(pr, [{ ...byReviewer(SHA), risk: "low" }], () => reviewers).risk, "low");
  assert.equal(forgePrOf(pr, [byOperator(SHA)]).approved, true);
  assert.equal(forgePrOf({ ...pr, headRefOid: PUSHED }, [byOperator(SHA)]).approved, false);
});

function fakeRun() {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "gh" && argv[1] === "view") return { status: 0, stdout: JSON.stringify({ state: "OPEN", headRefName: "team/x", headRefOid: SHA, statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] }), stderr: "" };
    if (file === "gh" && argv[1] === "merge") return { status: 0, stdout: "", stderr: "" };
    if (argv.includes("gate")) return { status: 0, stdout: JSON.stringify({ pr: 7, sha: SHA, level: "low", action: "merge", reason: "ok" }), stderr: "" };
    throw new Error("unexpected call " + file + " " + argv.join(" "));
  };
  return { run, merges: () => calls.filter((c) => c[0] === "gh" && c[2] === "merge"), gates: () => calls.filter((c) => c.includes("gate")) };
}

test("mergePr refuses a head with no approval before the gate or any merge", async () => {
  const f = fakeRun();
  const approval = { tasks: [byReviewer(PUSHED), { id: "t5", progress: [{ by: "claude#e1", text: `approved ${SHA}` }] }], reviewers: () => reviewers };
  await assert.rejects(mergePr(7, SHA, { run: f.run, cwd: "/host", approval }), (err) => err instanceof LandRefused && /#7 has no approval at aaaaaaaaaaaa/.test(err.message));
  assert.equal(f.gates().length, 0);
  assert.equal(f.merges().length, 0);
});

test("mergePr merges a head its run's reviewer approved, reading the reviewers of the PR's branch", async () => {
  const f = fakeRun();
  const branches = [];
  const approval = { tasks: [byReviewer(SHA)], reviewers: (branch) => (branches.push(branch), reviewers) };
  assert.deepEqual(await mergePr(7, SHA, { run: f.run, cwd: "/host", approval }), { merged: true, number: 7 });
  assert.deepEqual(branches, ["team/x"]);
  assert.equal(f.merges().length, 1);
});

test("the UI's land adapter refuses a merge it was given no approval for", async () => {
  await assert.rejects(hostLand.merge(7, SHA, {}), (err) => err instanceof LandRefused && /approval/.test(err.message));
});
