import { test } from "node:test";
import assert from "node:assert/strict";
import { checkState } from "../lib/land.ts";

// gh's statusCheckRollup keeps every run on the head: recorded-verify runs on "opened" before the record is written
// (and fails), then again on "edited" once it is. Only the latest run of each check speaks for the head (PR #405).
const run = (name, conclusion, startedAt, workflowName = "recorded-verify") => ({
  __typename: "CheckRun", name, workflowName, status: "COMPLETED", conclusion, startedAt, completedAt: startedAt,
});

test("checkState reads only the latest run of a check that ran more than once on the head", () => {
  const failedThenPassed = [run("recorded-verify", "FAILURE", "2026-12-17T19:37:10Z"), run("recorded-verify", "SUCCESS", "2026-12-17T19:39:40Z")];
  assert.equal(checkState(failedThenPassed), "success");
  assert.equal(checkState([...failedThenPassed].reverse()), "success");
  assert.equal(checkState([run("recorded-verify", "SUCCESS", "2026-12-17T19:37:10Z"), run("recorded-verify", "FAILURE", "2026-12-17T19:39:40Z")]), "failure");
});

test("checkState keeps a rerun that is still going as pending", () => {
  const rerun = { __typename: "CheckRun", name: "recorded-verify", workflowName: "recorded-verify", status: "IN_PROGRESS", conclusion: "", startedAt: "2026-12-17T19:40:00Z" };
  assert.equal(checkState([run("recorded-verify", "FAILURE", "2026-12-17T19:37:10Z"), rerun]), "pending");
});

test("checkState keeps same-named jobs of different workflows apart", () => {
  assert.equal(checkState([run("test", "FAILURE", "2026-12-17T19:37:10Z", "tests"), run("test", "SUCCESS", "2026-12-17T19:39:40Z", "other")]), "failure");
});

test("a status context counts only its latest state", () => {
  const ctx = (state, startedAt) => ({ __typename: "StatusContext", context: "ci/legacy", state, startedAt });
  assert.equal(checkState([ctx("FAILURE", "2026-12-17T19:37:10Z"), ctx("SUCCESS", "2026-12-17T19:39:40Z")]), "success");
});
