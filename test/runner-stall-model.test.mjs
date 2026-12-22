// A stalled OpenCode turn whose local model server hangs says so, in the notice and in the offline reason.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const TO_ALL = "temmo-demo--to--all";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function stalled(t, handler) {
  const http = createServer(handler);
  await new Promise((done) => http.listen(0, "127.0.0.1", done));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-stall-model-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  const config = path.join(home, ".config");
  mkdirSync(path.join(config, "temmo"), { recursive: true });
  mkdirSync(path.join(config, "opencode"));
  writeFileSync(path.join(config, "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  writeFileSync(path.join(config, "opencode", "opencode.json"), JSON.stringify({ provider: { box: { options: { baseURL: `http://127.0.0.1:${http.address().port}/v1` } } } }));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: config, TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "opencode,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  let clock = 1_000_000;
  const adapter = createFakeAdapter({ harness: "opencode", capabilities: { places: ["folder"] } });
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["opencode", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")),
    env, startGapMs: 0, watch: false, now: () => clock, modelProbeMs: 1000,
  });
  await runner.boot();
  t.after(() => runner.stop());
  const session = (await runner.start({ project: "demo", harness: "opencode", model: "box/m", prompt: "hang please", place: "folder" })).session;
  await until(() => fake.state.publishes.some((p) => p.message.includes("RUN_STARTED")), "turn to start");
  clock += 30 * 60_000 + 1;
  await runner.pump();
  const notices = () => fake.state.publishes.filter((p) => p.topic === TO_ALL && p.message.includes("has had no activity for"));
  await until(() => notices().length, "stall notice");
  assert.equal(notices().length, 1);
  return { session, text: notices()[0].message, cfg };
}

test("a hung local model is named in the notice and the offline reason", async (t) => {
  const { session, text, cfg } = await stalled(t, () => {});
  assert.equal(text, `${session} has had no activity for 30 minutes; its model box/m did not answer a test prompt within 1 s. Restart that model server or switch the session's model. Stop it with: temmo interrupt ${session}`);
  assert.equal(readOwned(cfg, session.split("#")[1]).down.reason, "model box/m did not answer a test prompt within 1 s");
});

test("an answering local model leaves the plain notice", async (t) => {
  const { session, text } = await stalled(t, (req, res) => res.end("{}"));
  assert.equal(text, `${session} has had no activity for 30 minutes; its turn may be stalled. Stop it with: temmo interrupt ${session}`);
});
