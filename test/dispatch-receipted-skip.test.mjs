// A runner delivery receipts a message and may leave it unseen. The dispatcher must not push that id again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { claimInbox, sendMessage } from "../lib/messaging.ts";
import { sendReceipts, settleReceipts } from "../lib/receipts.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { createDispatcher } from "../web/server/dispatch.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OPENCODE_ID = "ses_0123456789abcdefghijABCDEFGH";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-dispatch-receipt-");
  const env = peerEnv(fake, {
    peer: "operator",
    TEMMO_PEERS: "alice,bob,codex,opencode,cursor",
    TEMMO_STATE_DIR: join(home, "state"),
    HOME: home,
  });
  const cfg = loadConfig(env);
  const label = sessionLabel(OPENCODE_ID);
  const address = `opencode#${label}`;
  const registry = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(registry, { recursive: true });
  writeState(join(registry, `${address}.json`), {
    id: address, sessionId: OPENCODE_ID, cwd: home, harness: "opencode", event: "Stop",
    seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid),
  });
  const bob = loadConfig(peerEnv(fake, { peer: "bob", TEMMO_PEERS: env.TEMMO_PEERS, TEMMO_STATE_DIR: cfg.stateDir, HOME: home }));
  const target = loadConfig({ ...env, TEMMO_PEER: "opencode" }, { session: label });
  const calls = [];
  const dispatcher = createDispatcher({
    projects: () => [cfg], env: { HOME: home },
    opencode: async (method, path, options) => { calls.push([method, path, options.body]); return { ok: true, status: 200, body: {} }; },
    idle: async () => "idle",
  });
  return { bob, target, address, calls, dispatcher };
}

test("the dispatcher does not push a direct message this session already receipted", async (t) => {
  const { bob, target, address, calls, dispatcher } = await setup(t);
  const first = await sendMessage(bob, address, "already read");
  const second = await sendMessage(bob, address, "also already read");
  sendReceipts(target, [first.id, second.id]);
  await settleReceipts();
  await until(async () => (await claimInbox(target, { commit: false })).length === 2, "both messages still unseen");
  const counts = await dispatcher.tick();
  assert.equal(counts.delivered, 0);
  assert.equal(calls.filter(([method]) => method === "POST").length, 0);
  assert.deepEqual(await claimInbox(target), []);
});

test("the dispatcher still pushes a new direct message beside a receipted one", async (t) => {
  const { bob, target, address, calls, dispatcher } = await setup(t);
  const old = await sendMessage(bob, address, "already read");
  sendReceipts(target, [old.id]);
  await settleReceipts();
  await sendMessage(bob, address, "fresh");
  const counts = await dispatcher.tick();
  assert.equal(counts.delivered, 1);
  const prompt = calls.find(([method]) => method === "POST");
  assert.match(prompt[2].text, /fresh/);
  assert.doesNotMatch(prompt[2].text, /already read/);
  assert.match(prompt[2].text, /1 new peer message/);
});
