// A queued message the runner already holds kept the turn waiting: Retry delivery only marked it urgent.
// Send now must cut a harness that cannot steer, and the queued copy must run once.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { sendQueuedNow } from "../runner/send-now.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

function setup(fake) {
  const home = tempDir({ after }, "temmo-send-now-");
  startInFolder(home);
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "cursor,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000",
  };
  return { env, cfg: loadConfig(env, { cwd: root }), db: path.join(home, "state", "runner.db") };
}

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const direct = (label, body) => JSON.stringify({
  v: 1, kind: "msg", from: "operator", to: "cursor", toSession: label, operatorThread: true,
  ts: new Date().toISOString(), body,
});

test("Send now on a queued message cuts the turn and does not deliver the message twice", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "cursor", capabilities: { steer: false } });
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db),
    env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0,
  });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "cursor", prompt: "hang please" });
    await until(() => runner.get(session).status === "running", "running");
    const label = session.split("#")[1];
    const posted = fake.inject("temmo-demo--to--cursor", direct(label, "read this now"));
    const id = posted?.id;
    assert.equal(typeof id, "string", "the bus returns the message id Send now dedupes on");
    await until(() => runner.get(session).status === "running", "still running after the plain queue");
    const answer = await sendQueuedNow(runner, session, { text: "read this now", id });
    assert.equal(answer.status, "interrupted");
    await until(() => adapter.calls.some((c) => c.op === "send" && String(c.text).includes("read this now")), "the queued message ran");
    const copies = adapter.calls.filter((c) => c.op === "send" && String(c.text).includes("read this now"));
    assert.equal(copies.length, 1, "Send now does not queue a second copy");
  } finally {
    await runner.stop();
    await fake.close();
  }
});

test("Send now after a steer does not steer the same message again", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "cursor", capabilities: { steer: true } });
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db),
    env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0,
  });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "cursor", prompt: "hang please" });
    await until(() => runner.get(session).status === "running", "running");
    const label = session.split("#")[1];
    const posted = fake.inject("temmo-demo--to--cursor", direct(label, "read this now"));
    const id = posted?.id;
    assert.equal(typeof id, "string", "the bus returns the message id Send now dedupes on");
    await until(() => adapter.calls.some((c) => c.op === "steer" && String(c.text).includes("read this now")), "the first delivery steered");
    const answer = await sendQueuedNow(runner, session, { text: "read this now", id });
    assert.equal(answer.status, "steered");
    const steers = adapter.calls.filter((c) => c.op === "steer" && String(c.text).includes("read this now"));
    assert.equal(steers.length, 1, "Send now does not steer a message the turn already has");
    assert.ok(!adapter.calls.some((c) => c.op === "interrupt"), "a harness that can steer keeps the running turn");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
