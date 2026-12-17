import { test } from "node:test";
import assert from "node:assert/strict";
import { commitOption } from "../web/lib/branch-picker.ts";

const REFS = [
  { name: "main", remote: false, date: 1, sha: "1111111111111111111111111111111111111111" },
  { name: "feat/login", remote: false, date: 2, sha: "2222222222222222222222222222222222222222" },
];

test("a short or full lowercase sha offers a start-from-commit row", () => {
  assert.deepEqual(commitOption("a1b2c3d", REFS), { sha: "a1b2c3d" });
  assert.deepEqual(commitOption("  0123456789abcdef0123456789abcdef01234567 ", REFS), { sha: "0123456789abcdef0123456789abcdef01234567" });
});

test("a query that is not a commit id offers no commit row", () => {
  assert.equal(commitOption("", REFS), null);
  assert.equal(commitOption("abc", REFS), null, "shorter than seven characters");
  assert.equal(commitOption("A1B2C3D", REFS), null, "git prints lowercase ids");
  assert.equal(commitOption("#12", REFS), null, "a pull request number");
  assert.equal(commitOption("feat/login", REFS), null, "a branch name");
  assert.equal(commitOption("a1b2c3dz", REFS), null, "non-hex characters");
});

test("a hex name that is already a local branch is the branch, not a commit", () => {
  const refs = [...REFS, { name: "deadbeef", remote: false, date: 3, sha: "3333333333333333333333333333333333333333" }];
  assert.equal(commitOption("deadbeef", refs), null);
  // A remote ref of the same name does not claim the name for a local branch.
  assert.deepEqual(commitOption("deadbeef", [{ name: "origin/deadbeef", remote: true, date: 3, sha: "3" }]), { sha: "deadbeef" });
});
