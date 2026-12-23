import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeEnabled, githubForge, landPr, verdict } from "../lib/forge.ts";

// Recorded in the shape gh prints for statusCheckRollup: CheckRuns carry a status, StatusContexts a state.
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "StatusContext", context: "lint", state: "SUCCESS" }];
const red = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const pending = [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }];
const sha = "a".repeat(40);
const pr = (over = {}) => ({ number: 9, headSha: sha, approved: true, risk: "low", checks: green, ...over });

function recorder(stdout = "https://github.com/o/r/pull/9", status = 0, stderr = "") {
  const calls = [];
  const run = async (file, argv) => {
    // The harness gate runs before --auto; this fake answers it "merge" and it is not a forge call.
    if (file === process.execPath) return { status: 0, stdout: JSON.stringify({ action: "merge", level: "low", reason: "ok" }), stderr: "" };
    calls.push([file, ...argv]);
    return { status, stdout, stderr };
  };
  return { run, calls };
}

test("an approved, low-risk PR with green checks enables auto-merge pinned to its head", async () => {
  const gh = recorder();
  const out = await landPr(githubForge(gh.run, "/repo"), pr(), true);
  assert.deepEqual(out, { action: "auto-merge", detail: "https://github.com/o/r/pull/9" });
  assert.deepEqual(gh.calls, [["gh", "pr", "merge", "9", "--auto", "--rebase", "--match-head-commit", sha]]);
});

test("a medium-risk approved PR may auto-merge", () => {
  assert.deepEqual(verdict(pr({ risk: "medium" }), true), { merge: true });
});

test("red checks refuse the merge and make no forge call", async () => {
  const gh = recorder();
  const out = await landPr(githubForge(gh.run, "/repo"), pr({ checks: red }), true);
  assert.deepEqual(out, { action: "refused", reason: "checks failure" });
  assert.equal(gh.calls.length, 0);
});

test("pending checks refuse the merge", () => {
  assert.deepEqual(verdict(pr({ checks: pending }), true), { merge: false, reason: "checks pending" });
});

test("a PR with no checks refuses the merge", () => {
  assert.deepEqual(verdict(pr({ checks: [] }), true), { merge: false, reason: "checks none" });
});

test("an unapproved head refuses the merge and makes no forge call", async () => {
  const gh = recorder();
  const out = await landPr(githubForge(gh.run, "/repo"), pr({ approved: false }), true);
  assert.deepEqual(out, { action: "refused", reason: "the PR head is not approved" });
  assert.equal(gh.calls.length, 0);
});

test("a high-risk PR refuses the merge; an unknown risk refuses too", () => {
  assert.deepEqual(verdict(pr({ risk: "high" }), true), { merge: false, reason: "risk high may not auto-merge" });
  assert.deepEqual(verdict(pr({ risk: undefined }), true), { merge: false, reason: "risk is unknown" });
});

test("with the flag off nothing happens, even for an approved green low-risk PR", async () => {
  const gh = recorder();
  const out = await landPr(githubForge(gh.run, "/repo"), pr(), false);
  assert.deepEqual(out, { action: "refused", reason: "auto-merge is off (separate from auto-deploy)" });
  assert.equal(gh.calls.length, 0);
});

test("the flag is off unless it is exactly 1", () => {
  assert.equal(forgeEnabled({}), false);
  assert.equal(forgeEnabled({ TEMMO_FORGE_AUTO_MERGE: "true" }), false);
  assert.equal(forgeEnabled({ TEMMO_FORGE_AUTO_MERGE: "1" }), true);
});

test("a gh refusal surfaces its last stderr line", async () => {
  const gh = recorder("", 1, "warning: x\nGraphQL: auto-merge is not allowed for this repository");
  await assert.rejects(landPr(githubForge(gh.run, "/repo"), pr(), true), /gh pr merge #9 failed: GraphQL: auto-merge is not allowed/);
});
