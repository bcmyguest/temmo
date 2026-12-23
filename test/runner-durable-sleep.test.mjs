import test, { after as afterAll, mock } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { openDurable } from "../lib/durable.ts";
import { tempDir } from "./helpers/tmp.mjs";

const dbFile = () => path.join(tempDir({ after: afterAll }, "temmo-sleep-"), "runner.db");

test("a durable sleep keeps its deadline across a restart: the rest of the wait, not a new one", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  t.after(() => mock.timers.reset());
  const pass = async (ms) => { mock.timers.tick(ms); await new Promise((r) => setImmediate(r)); };
  const file = dbFile();
  let after = 0;
  const sleep = 2000;
  const flow = async (wf) => { await wf.sleep(sleep); after += 1; return "woke"; };
  const first = openDurable(file);
  first.register("flow", flow);
  first.startWorkflow("flow", "w1", {});
  // Half the sleep passes before the restart.
  await pass(sleep / 2);
  await first.close();
  assert.equal(after, 0);

  const second = openDurable(file);
  second.register("flow", flow);
  const started = Date.now();
  second.recover();
  while (second.status("w1").status !== "SUCCESS" && Date.now() - started < 2 * sleep) await pass(20);
  const waited = Date.now() - started;
  assert.equal(await second.result("w1"), "woke");
  assert.ok(waited < sleep * 0.9, `waited ${waited} ms after the restart; a fresh ${sleep} ms sleep would take longer`);
  assert.equal(after, 1);
  await second.close();
});

test("startWorkflowOnce starts a workflow id once and returns null for a repeat", async () => {
  const log = openDurable(":memory:");
  let runs = 0;
  log.register("flow", async () => { runs += 1; return "done"; });
  const first = log.startWorkflowOnce("flow", "once", {});
  assert.equal(await first, "done");
  assert.equal(log.startWorkflowOnce("flow", "once", {}), null);
  assert.equal(runs, 1);
  await log.close();
});

test("prune deletes the steps and messages of finished workflows older than the cut-off, keeps their rows and pending ones", async () => {
  const log = openDurable(":memory:");
  log.register("flow", async (wf) => wf.step("a", () => 1));
  log.register("pending", async (wf) => wf.recv("never"));
  await log.startWorkflowOnce("flow", "done", {});
  log.startWorkflowOnce("pending", "waiting", {});
  assert.equal(log.prune(["flow", "pending"], Date.now() + 60_000), 1);
  // The row stays as a tombstone, so the message it guards never starts again.
  assert.equal(log.status("done").status, "SUCCESS");
  assert.equal(log.steps("done").length, 0);
  assert.equal(log.startWorkflowOnce("flow", "done", {}), null);
  assert.equal(log.status("waiting").status, "PENDING");
  await log.close();
});

test("listNamed returns the newest workflows of one name with parsed input", async () => {
  const log = openDurable(":memory:");
  log.register("flow", async () => "ok");
  await log.startWorkflowOnce("flow", "a", { n: 1 });
  await log.startWorkflowOnce("flow", "b", { n: 2 });
  const rows = log.listNamed("flow", 10);
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.input.n, r.output]).sort(), [["a", "SUCCESS", 1, "ok"], ["b", "SUCCESS", 2, "ok"]]);
  await log.close();
});
