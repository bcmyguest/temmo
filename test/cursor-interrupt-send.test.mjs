// A harness that cannot steer (Cursor's adapter today: ACP has no way to add input to a running prompt) must not make
// an urgent send wait out the whole turn. "Send now" cuts the turn and the message starts the next one; a plain send
// still queues for the turn's end, because cutting on every message would be worse than waiting.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

function setup(fake) {
  const home = tempDir({ after }, "temmo-nosteer-");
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

const direct = (label, body, extra = {}) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "cursor", toSession: label, operatorThread: true, ts: new Date().toISOString(), body, ...extra });

// A Cursor-shaped adapter: it has no steer, so the runner must cut the turn instead.
const cursorLike = () => createFakeAdapter({ harness: "cursor", capabilities: { steer: false } });

test("an urgent message to a running harness that cannot steer cuts the turn and starts the next one", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = cursorLike();
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "cursor", prompt: "hang please" });
    await until(() => runner.get(session).status === "running", "running");
    const label = session.split("#")[1];
    fake.inject("temmo-demo--to--cursor", direct(label, "stop, do this instead", { urgent: true }));
    await until(() => adapter.calls.some((c) => c.op === "interrupt"), "the running turn was cut");
    assert.ok(!adapter.calls.some((c) => c.op === "steer"), "a harness without steer is never steered");
    // The message is not lost: it is queued, so the turn the cut ends is followed by one that carries it.
    await until(() => adapter.calls.some((c) => c.op === "send" && String(c.text).includes("stop, do this instead")), "the message ran as the next turn");
  } finally {
    await runner.stop();
    await fake.close();
  }
});

test("a plain message to a harness that cannot steer waits for the turn instead of cutting it", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = cursorLike();
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "cursor", prompt: "hang please" });
    await until(() => runner.get(session).status === "running", "running");
    const label = session.split("#")[1];
    fake.inject("temmo-demo--to--cursor", direct(label, "no rush"));
    // Poll the whole window: a cut here would show up as an interrupt, and the turn must stay the running one.
    for (const end = Date.now() + 500; Date.now() < end;) {
      assert.ok(!adapter.calls.some((c) => c.op === "interrupt"), "a plain message never cuts a turn");
      assert.equal(runner.get(session).status, "running", "the turn is still the one that was running");
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(!adapter.calls.some((c) => c.op === "steer"), "a harness without steer is never steered");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
