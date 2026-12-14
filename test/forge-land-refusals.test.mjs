import assert from "node:assert/strict";
import { test } from "node:test";
import { approveAndLand } from "../lib/pr-flow.ts";
import { LandRefused } from "../lib/land.ts";

// F6 of docs/code-landing.md: with the flag on, a red check or an unapproved head makes no forge merge call.
const SHA = "a".repeat(40);
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const red = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const view = (checks) => ({ number: 9, title: "t", url: "u", headRefName: "team/x", headRefOid: SHA, additions: 1, deletions: 0, state: "OPEN", statusCheckRollup: checks });
const approved = { id: "build-a", risk: "low", review: { branch: "team/x", commit: SHA, decision: { action: "accept", at: 1, by: "operator" } } };
const unapproved = { id: "build-a", risk: "low" };
const ON = { TEMMO_FORGE_AUTO_MERGE: "1" };

function fake(checks) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "gh" && argv[1] === "view") return { status: 0, stdout: JSON.stringify(view(checks)), stderr: "" };
    if (argv.includes("gate")) return { status: 0, stdout: JSON.stringify({ pr: 9, sha: SHA, reason: "ok" }), stderr: "" };
    if (file === "gh" && argv[1] === "merge") return { status: 0, stdout: "https://github.com/o/r/pull/9", stderr: "" };
    throw new Error("unexpected call " + file + " " + argv.join(" "));
  };
  return { run, merges: () => calls.filter((c) => c[0] === "gh" && c[2] === "merge") };
}

test("flag on, approved but a red check: refused and no pr merge call", async () => {
  const f = fake(red);
  await assert.rejects(approveAndLand({ run: f.run, cwd: "/repo" }, 9, SHA, [approved], ON), LandRefused);
  assert.equal(f.merges().length, 0);
});

test("flag on, green but no approval for this head: refused and no pr merge call", async () => {
  const f = fake(green);
  await assert.rejects(approveAndLand({ run: f.run, cwd: "/repo" }, 9, SHA, [unapproved], ON), LandRefused);
  assert.equal(f.merges().length, 0);
});
