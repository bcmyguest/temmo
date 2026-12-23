import assert from "node:assert/strict";
import { test } from "node:test";
import { approveAndLand } from "../lib/pr-flow.ts";
import { LandRefused, mergeHold } from "../lib/land.ts";

// F6 of docs/code-landing.md: the phone's approve-and-land is the forge's land path. The harness gate still decides first,
// so a high-risk head makes no merge call and blocks its task on the Merge/Hold ask.
const SHA = "a".repeat(40);
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const view = { number: 9, title: "t", url: "u", headRefName: "team/x", headRefOid: SHA, additions: 1, deletions: 0, state: "OPEN", statusCheckRollup: green };
const task = { id: "build-a", risk: "low", review: { branch: "team/x", commit: SHA, decision: { action: "accept", at: 1, by: "operator" } } };
const ON = { TEMMO_FORGE_AUTO_MERGE: "1" };

function fake(gateStatus) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "gh" && argv[1] === "view") return { status: 0, stdout: JSON.stringify(view), stderr: "" };
    if (file === "gh" && argv[1] === "merge") return { status: 0, stdout: "https://github.com/o/r/pull/9", stderr: "" };
    if (argv.includes("gate")) return { status: gateStatus, stdout: JSON.stringify({ pr: 9, sha: SHA, reason: "touches lib/land.ts" }), stderr: "" };
    throw new Error("unexpected call " + file + " " + argv.join(" "));
  };
  return { run, merges: () => calls.filter((c) => c[0] === "gh" && c[2] === "merge") };
}

test("flag on, approved and green: exactly one pinned auto-merge call", async () => {
  const f = fake(0);
  assert.deepEqual(await approveAndLand({ run: f.run, cwd: "/repo" }, 9, SHA, [task], ON), { action: "auto-merge", detail: "https://github.com/o/r/pull/9" });
  assert.deepEqual(f.merges(), [["gh", "pr", "merge", "9", "--auto", "--rebase", "--match-head-commit", SHA]]);
});

test("flag on, approved and green but the gate says high: no merge call, and the task is blocked on Merge/Hold", async () => {
  const f = fake(10);
  const updates = [];
  const tasks = { update: async (id, patch) => { updates.push([id, patch]); return {}; } };
  await assert.rejects(approveAndLand({ run: f.run, cwd: "/repo" }, 9, SHA, [task], ON, { hold: mergeHold(tasks, task.id, SHA, 9) }), LandRefused);
  assert.equal(f.merges().length, 0);
  assert.equal(updates.length, 1);
  const [id, patch] = updates[0];
  assert.equal(id, "build-a");
  assert.equal(patch.status, "blocked");
  assert.deepEqual(patch.ask.options, ["Merge", "Hold"]);
  assert.match(patch.ask.text, /Merge #9\? risk high/);
});

test("flag off: the gate never runs and gh records no pr merge --auto call", async () => {
  const f = fake(0);
  await assert.rejects(approveAndLand({ run: f.run, cwd: "/repo" }, 9, SHA, [task], {}), /auto-merge is off \(separate from auto-deploy\)/);
  assert.equal(f.merges().length, 0);
});
