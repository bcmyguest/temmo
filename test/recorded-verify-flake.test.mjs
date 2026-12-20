// A recorded verify is a snapshot of one run on the author's machine. The full suite runs there under whatever load the
// host has, so a timing test can fail while the same commit's suite passes on a clean CI runner. Without an escape, one
// local flake reds a PR forever: only a new push rewrites the record. docs/harness2-v2.md R2.4 names the rule — a
// sibling run of the same commit that passed makes the failure a flake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRecord, formatRecord } from "../harness-core/verify.mjs";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const record = (exitCode) => formatRecord({ sha: SHA, exitCode, output: "output", command: "npm test" });

test("a failing record is accepted when the same head's tests passed in CI", () => {
  const result = checkRecord(record(1), SHA, { testPassed: true });
  assert.equal(result.ok, true);
  assert.match(result.reason, /the same head's tests passed in CI, so the failure is a local flake/);
});

test("a failing record still fails when CI has not passed the same head", () => {
  const result = checkRecord(record(1), SHA, { testPassed: false });
  assert.equal(result.ok, false);
  assert.match(result.reason, /failed with exit 1$/);
});

test("the escape needs no CI answer at all, so a caller without one keeps the strict reading", () => {
  assert.equal(checkRecord(record(1), SHA).ok, false, "no options means no CI pass to appeal to");
  assert.equal(checkRecord(record(0), SHA).ok, true, "a passing record never needs the escape");
});

test("the escape never covers a record made at another head", () => {
  // A green CI run on the head says nothing about code the record never saw, so the sha check stays first.
  const result = checkRecord(record(1), OTHER, { testPassed: true });
  assert.equal(result.ok, false);
  assert.match(result.reason, /differs from the head/);
});

test("a missing record fails even with CI green", () => {
  const result = checkRecord("no record here", SHA, { testPassed: true });
  assert.equal(result.ok, false);
  assert.match(result.reason, /no recorded verify/);
});
