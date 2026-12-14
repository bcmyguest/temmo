// gh lists every run of a check, a rerun and the run a PR edit starts included. The merge sweep and the pattern checks
// read the latest run per workflow and name, so an older failure that a later run passed does not bounce the PR.
import test from "node:test";
import assert from "node:assert/strict";
import { checkState } from "../lib/land.ts";
import { failingChecks } from "../lib/pattern-checks.ts";

const run = (conclusion, startedAt, extra = {}) => ({
  __typename: "CheckRun", name: "recorded-verify", workflowName: "recorded-verify", status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion: conclusion || "", startedAt, completedAt: conclusion ? startedAt : "", detailsUrl: "https://github.com/acme/demo/actions/runs/1/job/2", ...extra,
});

test("an older recorded-verify FAILURE and a newer SUCCESS on the same head give success", () => {
  const rollup = [run("FAILURE", "2026-12-14T07:05:00Z"), run("SUCCESS", "2026-12-14T07:07:00Z")];
  assert.equal(checkState(rollup), "success");
  assert.deepEqual(failingChecks(rollup), []);
});

test("a newer FAILURE after an older SUCCESS still fails the head", () => {
  const rollup = [run("SUCCESS", "2026-12-14T07:05:00Z"), run("FAILURE", "2026-12-14T07:07:00Z")];
  assert.equal(checkState(rollup), "failure");
  assert.equal(failingChecks(rollup).length, 1);
});

test("a newer run still pending over an older FAILURE is pending, not failed", () => {
  const rollup = [run("FAILURE", "2026-12-14T07:05:00Z"), run(null, "2026-12-14T07:08:00Z")];
  assert.equal(checkState(rollup), "pending");
});

test("runs of different workflows with the same job name are kept apart", () => {
  const rollup = [run("FAILURE", "2026-12-14T07:05:00Z"), run("SUCCESS", "2026-12-14T07:07:00Z", { workflowName: "tests" })];
  assert.equal(checkState(rollup), "failure");
});
