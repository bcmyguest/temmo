// Harness² v2 step 3, the runner side: the CI watch that openSessionPr starts for every PR request, a solo thread's
// included. A real failure reaches the requesting agent once; green is a progress note; the watch stops on 0 and 10.
import test from "node:test";
import assert from "node:assert/strict";
import { ciWatchStep, restartPrCiWatch, stopPrCiWatches, watchPrCi } from "../lib/pr-ci.ts";

const SHA = "dddddddddddddddddddddddddddddddddddddddd";
const link = (run) => `https://github.com/o/r/actions/runs/${run}/job/1`;

function fakeGh({ checks, runs = [], log = "" }) {
  return (args) => {
    const [a, b] = args;
    if (a === "pr" && b === "view") return { status: 0, stdout: JSON.stringify({ headRefOid: SHA }), stderr: "" };
    if (a === "pr" && b === "checks") return { status: 0, stdout: JSON.stringify(checks), stderr: "" };
    if (a === "run" && b === "list") return { status: 0, stdout: JSON.stringify(runs), stderr: "" };
    if (a === "run" && b === "view") return { status: 0, stdout: log, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
}

function recorder() {
  const got = { progress: [], wake: [], operator: [] };
  return { got, deliver: { progress: (t) => got.progress.push(t), wake: (t) => got.wake.push(t), operator: (t) => got.operator.push(t) } };
}

test("a solo thread PR with a failing check delivers one message to its agent, and the watch ends", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(9) }], runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "not ok 1 - thread case" });
  const { got, deliver } = recorder();
  const first = await ciWatchStep({ pr: "https://github.com/o/r/pull/12", gh, deliver });
  assert.equal(first.done, true, "exit 10 ends the watch");
  assert.equal(got.wake.length, 1);
  assert.match(got.wake[0], /not ok 1 - thread case/);
  // A later look on the same head sends nothing more.
  const second = await ciWatchStep({ pr: "https://github.com/o/r/pull/12", gh, ledger: first.ledger, deliver });
  assert.equal(got.wake.length, 1, "still one wake for the head");
  assert.equal(second.action.kind, "none");
});

test("a green PR gets one progress note and ends the watch", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "pass", link: link(1) }] });
  const { got, deliver } = recorder();
  const step = await ciWatchStep({ pr: "7", gh, deliver });
  assert.equal(step.done, true);
  assert.deepEqual(got.progress, [`CI green at ${SHA}, ready to land`]);
  assert.equal(got.wake.length, 0);
});

test("a pending PR keeps the watch looking, and watchPrCi stops at maxTicks", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "pending", link: link(1) }] });
  const { got, deliver } = recorder();
  const handle = watchPrCi({ pr: "7", gh, deliver, intervalMs: 5, maxTicks: 3 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  handle.stop();
  assert.equal(got.wake.length + got.progress.length + got.operator.length, 0, "waiting sends nothing");
});

test("watchPrCi wakes the author once for a real failure, then stops", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(9) }], runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "x" });
  const { got, deliver } = recorder();
  const handle = watchPrCi({ pr: "7", gh, deliver, intervalMs: 5, maxTicks: 50 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  handle.stop();
  assert.equal(got.wake.length, 1);
});

test("a refused wake is not marked sent: the next look delivers it", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(9) }], runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "x" });
  const sent = [];
  let refuse = true;
  const deliver = { progress() {}, operator() {}, wake: (t) => { if (refuse) { refuse = false; throw new Error("409 closing"); } sent.push(t); } };
  const first = await ciWatchStep({ pr: "7", gh, deliver });
  assert.equal(first.done, false, "a refused send is not the end of the watch");
  const second = await ciWatchStep({ pr: "7", gh, ledger: first.ledger, deliver });
  assert.equal(second.done, true);
  assert.equal(sent.length, 1, "the author hears the failure once, on the retry");
});

test("two requests on one PR wake the author once for the same head", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(9) }], runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "x" });
  const { got, deliver } = recorder();
  const reg = new Map();
  restartPrCiWatch(reg, "7", { deliver, intervalMs: 5, maxTicks: 50, gh });
  restartPrCiWatch(reg, "7", { deliver, intervalMs: 5, maxTicks: 50, gh }); // an update request while the first watch is still pending
  await new Promise((resolve) => setTimeout(resolve, 80));
  restartPrCiWatch(reg, "7", { deliver, intervalMs: 5, maxTicks: 50, gh }); // a third request after the author was woken for this head
  await new Promise((resolve) => setTimeout(resolve, 80));
  stopPrCiWatches(reg);
  assert.equal(got.wake.length, 1, "one wake for one head, however many requests");
  assert.equal(reg.size, 0);
});

test("a new head after a wake is watched afresh and may wake the author again", async () => {
  const gh1 = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(9) }], runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "x" });
  const gh2base = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(19) }], runs: [{ databaseId: 19, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "y" });
  const gh2 = (args) => (args[0] === "pr" && args[1] === "view" ? { status: 0, stdout: JSON.stringify({ headRefOid: "e".repeat(40) }), stderr: "" } : gh2base(args));
  const { got, deliver } = recorder();
  const reg = new Map();
  restartPrCiWatch(reg, "7", { deliver, intervalMs: 5, maxTicks: 50, gh: gh1 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  restartPrCiWatch(reg, "7", { deliver, intervalMs: 5, maxTicks: 50, gh: gh2 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  stopPrCiWatches(reg);
  assert.equal(got.wake.length, 2);
});

test("stopAll ends a pending watch, so a shutdown sends nothing", async () => {
  const gh = fakeGh({ checks: [{ name: "test", bucket: "fail", link: link(9) }], runs: [{ databaseId: 9, workflowName: "ci", conclusion: "failure", attempt: 1 }], log: "x" });
  const { got, deliver } = recorder();
  const reg = new Map();
  restartPrCiWatch(reg, "7", { deliver, intervalMs: 5, maxTicks: 50, gh });
  stopPrCiWatches(reg);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(got.wake.length, 0);
});
