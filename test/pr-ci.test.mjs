// Harness² v2 step 3 (docs/harness2-v2.md): the CI watcher after request_pr. harness-core/ci.mjs tick does the reads and the
// flake rerun; lib/pr-ci.ts decides what the author hears. gh is faked, so no network and no GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import { decidePrCi, runPrCiTick, PR_CI_EXIT } from "../lib/pr-ci.ts";

const SHA = "dddddddddddddddddddddddddddddddddddddddd";
const link = (run, job = 1) => `https://github.com/o/r/actions/runs/${run}/job/${job}`;

/** A fake gh: answers the calls tick makes from the given checks and runs, and records every call. */
function fakeGh({ checks, runs = [], logs = {}, viewStatus = 0 }) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const [a, b, c] = args;
    if (a === "pr" && b === "view") return viewStatus ? { status: viewStatus, stdout: "", stderr: "gh: boom" } : { status: 0, stdout: JSON.stringify({ headRefOid: SHA }), stderr: "" };
    if (a === "pr" && b === "checks") return { status: 0, stdout: JSON.stringify(checks), stderr: "" };
    if (a === "run" && b === "list") return { status: 0, stdout: JSON.stringify(runs), stderr: "" };
    if (a === "run" && b === "rerun") return { status: 0, stdout: "", stderr: "" };
    if (a === "run" && b === "view") return { status: 0, stdout: logs[c] ?? "", stderr: "" };
    return { status: 1, stdout: "", stderr: "unexpected " + args.join(" ") };
  };
  return { gh, calls };
}

const green = [{ name: "test", bucket: "pass", link: link(1) }];
const failing = [{ name: "test", bucket: "fail", link: link(9) }];
const pending = [{ name: "test", bucket: "pending", link: link(9) }];

test("exit 0: one progress note, CI green at the head sha, ready to land", async () => {
  const { gh } = fakeGh({ checks: green });
  const r = await runPrCiTick({ pr: "7", gh });
  assert.equal(r.tick.exitCode, PR_CI_EXIT.done);
  assert.deepEqual(r.action, { kind: "green", text: `CI green at ${SHA}, ready to land` });
  const again = await runPrCiTick({ pr: "7", gh, ledger: r.ledger });
  assert.deepEqual(again.action, { kind: "none" }, "a second green tick on the same sha says nothing");
});

test("exit 10: the author is woken once with the failing job and its log excerpt", async () => {
  const { gh } = fakeGh({ checks: failing, runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], logs: { 9: "step: npm test\nnot ok 3 - a case" } });
  const r = await runPrCiTick({ pr: "7", gh });
  assert.equal(r.tick.exitCode, PR_CI_EXIT.needsAgent);
  assert.equal(r.action.kind, "wake");
  assert.match(r.action.text, /not ok 3 - a case/);
  assert.match(r.action.text, /test/);
});

test("exit 10 on the same head sha wakes no one twice", async () => {
  const { gh } = fakeGh({ checks: failing, runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], logs: { 9: "x" } });
  const first = await runPrCiTick({ pr: "7", gh });
  const second = await runPrCiTick({ pr: "7", gh, ledger: first.ledger });
  assert.equal(first.action.kind, "wake");
  assert.deepEqual(second.action, { kind: "none" });
});

test("exit 20: still waiting on pending checks, nothing is sent", async () => {
  const { gh } = fakeGh({ checks: pending });
  const r = await runPrCiTick({ pr: "7", gh });
  assert.equal(r.tick.exitCode, PR_CI_EXIT.waiting);
  assert.deepEqual(r.action, { kind: "none" });
});

test("exit 2: a gh error is noted to the operator once for the sha, not once per tick", async () => {
  const { gh } = fakeGh({ checks: green, viewStatus: 1 });
  const first = await runPrCiTick({ pr: "7", gh });
  assert.equal(first.tick.exitCode, PR_CI_EXIT.error);
  assert.equal(first.action.kind, "operator");
  assert.match(first.action.text, /gh error/);
  const second = await runPrCiTick({ pr: "7", gh, ledger: first.ledger });
  assert.deepEqual(second.action, { kind: "none" });
});

test("flake: a failure whose sibling run on the same head passed is rerun once and wakes no one", async () => {
  const runs = [
    { databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 },
    { databaseId: 8, workflowName: "ci", conclusion: "success", attempt: 1 },
  ];
  const { gh, calls } = fakeGh({ checks: failing, runs, logs: { 9: "x" } });
  const r = await runPrCiTick({ pr: "7", gh });
  assert.equal(r.tick.exitCode, PR_CI_EXIT.waiting, "the rerun is still in flight");
  assert.deepEqual(r.action, { kind: "none" });
  assert.ok(calls.some((c) => c[0] === "run" && c[1] === "rerun" && c[2] === "9"), "the failed run was rerun");
});

test("a new head sha starts a fresh ledger, so the author can be woken for the new push", () => {
  const t = { exitCode: PR_CI_EXIT.needsAgent, sha: "a".repeat(40), real: [{ name: "test" }] };
  const first = decidePrCi(t);
  const next = decidePrCi({ ...t, sha: "b".repeat(40) }, first.ledger);
  assert.equal(next.action.kind, "wake");
});
