import assert from "node:assert/strict";
import { test } from "node:test";
import { diffFiles, forgePrOf, approveAndLand, listFlow, prDiff, prRows } from "../lib/pr-flow.ts";
import { LandRefused } from "../lib/land.ts";

// Recorded in the shape gh prints: CheckRuns carry a status, StatusContexts a state.
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const red = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const pending = [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }];
const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const pr = (over = {}) => ({
  number: 9, title: "Phone PR flow", url: "https://github.com/o/r/pull/9", headRefName: "team/x", headRefOid: SHA,
  additions: 12, deletions: 3, state: "OPEN", statusCheckRollup: green, ...over,
});
// A build review the operator accepted at the PR head: the store's shape (lib/tasks.ts).
const accepted = (over = {}) => ({ id: "build-a", review: { branch: "team/x", commit: SHA, decision: { action: "accept", at: 1, by: "operator" } }, ...over });
const unreviewed = { id: "build-b", review: { branch: "team/y", commit: SHA } };

function recorder(answers = {}) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    const key = argv.slice(0, 2).join(" ");
    const hit = answers[key] ?? answers[argv[0] + " " + argv[1]];
    if (hit instanceof Error) throw hit;
    return hit ?? { status: 0, stdout: "", stderr: "" };
  };
  return { run, calls, merges: () => calls.filter(c => c[1] === "pr" && c[2] === "merge") };
}
const viewOf = (over = {}) => ({ status: 0, stdout: JSON.stringify(pr(over)), stderr: "" });

test("a PR with an accepted review at its head is approved and links its task", () => {
  const [row] = prRows([pr()], [accepted(), unreviewed], false);
  assert.equal(row.approved, true);
  assert.equal(row.task, "build-a");
  assert.equal(row.checks, "success");
  assert.equal(row.title, "Phone PR flow");
});

test("a review of an older head, or one not yet accepted, is not approval", () => {
  const stale = accepted({ review: { branch: "team/x", commit: OLD, decision: { action: "accept", at: 1, by: "operator" } } });
  const pending = accepted({ review: { branch: "team/x", commit: SHA } });
  assert.equal(prRows([pr()], [stale], false)[0].approved, false);
  assert.equal(prRows([pr()], [pending], false)[0].approved, false);
});

test("a PR with no linked task lists with no task and no approval", () => {
  const [row] = prRows([pr({ headRefName: "team/none" })], [accepted()], false);
  assert.equal(row.task, null);
  assert.equal(row.approved, false);
});

test("the gate says why a PR cannot land: the flag, then approval, risk and checks", () => {
  assert.deepEqual(prRows([pr()], [accepted({ risk: "low" })], false)[0].gate, { merge: false, reason: "auto-merge is off on this machine" });
  assert.deepEqual(prRows([pr()], [accepted({ risk: "low" })], true)[0].gate, { merge: true });
  assert.deepEqual(prRows([pr()], [accepted()], true)[0].gate, { merge: false, reason: "no risk is recorded for this task, so it cannot land (slice 2 follow-up: record risk)" });
  assert.deepEqual(prRows([pr({ statusCheckRollup: pending })], [accepted({ risk: "low" })], true)[0].gate, { merge: false, reason: "checks pending" });
  assert.deepEqual(prRows([pr({ statusCheckRollup: red })], [accepted({ risk: "low" })], true)[0].gate, { merge: false, reason: "checks failure" });
});

test("forgePrOf carries the raw check rollup and the store's risk for the linked task", () => {
  const forge = forgePrOf(pr(), [accepted({ risk: "medium" })]);
  assert.equal(forge.number, 9);
  assert.equal(forge.headSha, SHA);
  assert.equal(forge.approved, true);
  assert.equal(forge.risk, "medium");
  assert.deepEqual(forge.checks, green);
});

test("listFlow lists open PRs into main from gh with the gate for each", async () => {
  const gh = recorder({ "pr list": { status: 0, stdout: JSON.stringify([pr()]), stderr: "" } });
  const flow = await listFlow({ run: gh.run, cwd: "/repo" }, [accepted({ risk: "low" })], { TEMMO_FORGE_AUTO_MERGE: "1" });
  assert.equal(flow.prs.length, 1);
  assert.equal(flow.prs[0].gate.merge, true);
  assert.equal(gh.calls[0][0], "gh");
  assert.ok(gh.calls[0].includes("--base") && gh.calls[0].includes("main"));
});

test("approve and land on a green, approved, low-risk head enables auto-merge pinned to that head", async () => {
  const gh = recorder({ "pr view": viewOf(), "pr merge": { status: 0, stdout: "https://github.com/o/r/pull/9", stderr: "" } });
  const out = await approveAndLand({ run: gh.run, cwd: "/repo" }, 9, SHA, [accepted({ risk: "low" })], { TEMMO_FORGE_AUTO_MERGE: "1" });
  assert.deepEqual(out, { action: "auto-merge", detail: "https://github.com/o/r/pull/9" });
  assert.deepEqual(gh.merges()[0], ["gh", "pr", "merge", "9", "--auto", "--rebase", "--match-head-commit", SHA]);
});

test("red, pending or unapproved heads refuse to land and make no merge call", async () => {
  for (const [over, tasks] of [
    [{ statusCheckRollup: red }, [accepted({ risk: "low" })]],
    [{ statusCheckRollup: pending }, [accepted({ risk: "low" })]],
    [{}, [unreviewed]],
  ]) {
    const gh = recorder({ "pr view": viewOf(over) });
    await assert.rejects(approveAndLand({ run: gh.run, cwd: "/repo" }, 9, SHA, tasks, { TEMMO_FORGE_AUTO_MERGE: "1" }), LandRefused);
    assert.equal(gh.merges().length, 0);
  }
});

test("with the flag off nothing merges, even for an approved green low-risk head", async () => {
  const gh = recorder({ "pr view": viewOf() });
  await assert.rejects(approveAndLand({ run: gh.run, cwd: "/repo" }, 9, SHA, [accepted({ risk: "low" })], {}), /auto-merge is off on this machine/);
  assert.equal(gh.merges().length, 0);
});

test("a head that moved since the operator looked is refused before any gate", async () => {
  const gh = recorder({ "pr view": viewOf({ headRefOid: OLD }) });
  await assert.rejects(approveAndLand({ run: gh.run, cwd: "/repo" }, 9, SHA, [accepted({ risk: "low" })], { TEMMO_FORGE_AUTO_MERGE: "1" }), /moved after you looked/);
  assert.equal(gh.merges().length, 0);
});

test("a closed PR is refused", async () => {
  const gh = recorder({ "pr view": viewOf({ state: "MERGED" }) });
  await assert.rejects(approveAndLand({ run: gh.run, cwd: "/repo" }, 9, SHA, [accepted({ risk: "low" })], { TEMMO_FORGE_AUTO_MERGE: "1" }), /is merged/);
});

test("diffFiles counts +/- lines per file and folds a large file without its lines", () => {
  const small = "diff --git a/lib/a.ts b/lib/a.ts\n--- a/lib/a.ts\n+++ b/lib/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n";
  const big = "diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n" + Array.from({ length: 500 }, (_, i) => "+line " + i + "\n").join("");
  const [a, b] = diffFiles(small + big).files;
  assert.deepEqual([a.path, a.added, a.removed, a.folded], ["lib/a.ts", 2, 1, false]);
  assert.match(a.patch, /\+new/);
  assert.deepEqual([b.path, b.added, b.removed, b.folded, b.patch], ["big.txt", 500, 0, true, undefined]);
});

test("prDiff reads gh pr diff for one PR and returns its files", async () => {
  const gh = recorder({ "pr diff": { status: 0, stdout: "diff --git a/x b/x\n--- a/x\n+++ b/x\n+hi\n", stderr: "" } });
  const out = await prDiff({ run: gh.run, cwd: "/repo" }, 9);
  assert.deepEqual(gh.calls[0].slice(0, 4), ["gh", "pr", "diff", "9"]);
  assert.equal(out.files[0].path, "x");
  assert.equal(out.files[0].added, 1);
});
