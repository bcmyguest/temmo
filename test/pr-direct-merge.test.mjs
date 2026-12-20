// With auto-merge off, an approved green PR had no way to land from the phone: the gate refused, the Approve-and-land

const SHA = "a".repeat(40);
// button was disabled, and the operator was left with "Cannot land: auto-merge is off on this machine" (2026-12-20).
//
// `direct` merges now instead of enabling auto-merge. It keeps every safety rule that matters: the PR must be OPEN, the
// head must be the one the operator read, and it must be approved with green checks. What it drops is only the wait for
// a forge auto-merge that is switched off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { approveAndLand } from "../lib/pr-flow.ts";

// The PR's head branch, and a task whose review accepted this exact head (what forgePrOf reads for approval).
const BRANCH = "feat/a-change";
const pr = (over = {}) => JSON.stringify({
  number: 7, title: "A change", state: "OPEN", headRefName: BRANCH, headRefOid: SHA, additions: 1, deletions: 0,
  statusCheckRollup: [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }], ...over,
});
const approved = [{ id: "t1", status: "review", title: "t", detail: "", risk: "low", review: { branch: BRANCH, commit: SHA, decision: { action: "accept" } } }];

function run({ prJson = pr(), mergeFails = false } = {}) {
  const calls = [];
  const fn = async (file, argv) => {
    calls.push([file, ...argv].join(" "));
    if (argv[0] === "pr" && argv[1] === "view") return { status: 0, stdout: prJson, stderr: "" };
    if (argv[0] === "pr" && argv[1] === "merge") return mergeFails ? { status: 1, stdout: "", stderr: "not mergeable" } : { status: 0, stdout: "merged", stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  fn.calls = calls;
  return fn;
}

test("auto-merge off, direct merge: it merges now instead of refusing", async () => {
  const gh = run();
  const out = await approveAndLand({ run: gh, cwd: "/repo" }, 7, SHA, approved, {}, {}, true);
  assert.equal(out.action, "auto-merge");
  const merge = gh.calls.find(c => c.includes("pr merge"));
  assert.ok(merge, "gh pr merge ran");
  assert.match(merge, /--rebase/, "the merge is a rebase merge");
  assert.match(merge, new RegExp(`--match-head-commit ${SHA}`), "pinned to the head the operator read");
  assert.doesNotMatch(merge, /--auto/, "a direct merge does not wait for auto-merge");
});

test("auto-merge off without direct still refuses, as before", async () => {
  await assert.rejects(approveAndLand({ run: run(), cwd: "/repo" }, 7, SHA, approved, {}, {}), /is off/);
});

test("a direct merge is refused when the head is not approved", async () => {
  await assert.rejects(approveAndLand({ run: run(), cwd: "/repo" }, 7, SHA, [], {}, {}, true), /not approved/);
});

test("a direct merge is refused when checks are not green", async () => {
  const red = pr({ statusCheckRollup: [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }] });
  await assert.rejects(approveAndLand({ run: run({ prJson: red }), cwd: "/repo" }, 7, SHA, approved, {}, {}, true), /checks failure/);
});

test("a direct merge is refused when the head moved since it was read", async () => {
  const moved = pr({ headRefOid: "b".repeat(40) });
  await assert.rejects(approveAndLand({ run: run({ prJson: moved }), cwd: "/repo" }, 7, SHA, approved, {}, {}, true), /moved after you looked/);
});

test("a merge gh refuses is reported, not swallowed", async () => {
  await assert.rejects(approveAndLand({ run: run({ mergeFails: true }), cwd: "/repo" }, 7, SHA, approved, {}, {}, true), /gh pr merge/);
});
