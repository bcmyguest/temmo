// A session whose agent has no login is one Decisions item; Wake on it asks the runner to try again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activityTopic, loadConfig, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8797";
const post = (ui, action, body) => ui.handle(new Request(`${base}/api/${action}`, {
  method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
}), action);

async function setup(t, { runner, env: extra } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = { ...peerEnv(fake, { peer: "operator", TEMMO_PEERS: "claude", stateDir: tempDir(t, "temmo-state-") }), ...extra };
  const cfg = loadConfig(env);
  const registry = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(registry, { recursive: true });
  const label = sessionLabel("no-login"), address = "claude#" + label;
  writeState(join(registry, address + ".json"), { id: address, sessionId: "no-login", cwd: "/tmp", harness: "claude", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid) });
  const ui = createUi({ cfg, env, ...(runner ? { runner } : {}) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  return { fake, cfg, ui, label, address, signal: ctrl.signal };
}

test("a held session without a login waits in Decisions, and Wake tries again through the runner", async (t) => {
  const retries = [];
  const { cfg, ui, label, address, signal } = await setup(t, { runner: () => ({ retry: async (target) => { retries.push(target); return { status: 200, body: { status: "retrying" } }; } }) });
  writeOwned(cfg, { label, address, harness: "claude", nativeId: "no-login", project: cfg.project, status: "idle", run: null, approvals: [], login: { name: "Claude Code", command: "claude auth login", at: 5000 } });
  const data = await stateWhere(ui, "project=" + cfg.project, (state) => state.decisions?.length === 1, signal);
  assert.deepEqual([data.decisions[0].key, data.decisions[0].body, data.projectAttention], ["login:" + address, "Claude Code is not logged in", 1]);
  assert.equal(data.agents.find((agent) => agent.id === address).login.command, "claude auth login");
  assert.equal((await (await post(ui, "wake", { target: address })).json()).status, "Trying again");
  assert.deepEqual(retries, [address]);
});

test("a session the runner does not hold waits once its last activity row is the login error, until the next prompt", async (t) => {
  const { fake, cfg, ui, label, address, signal } = await setup(t);
  const row = (type, fields) => fake.inject(activityTopic(cfg.project), JSON.stringify({ v: 1, kind: "activity", from: "claude", session: label, harness: "claude", type, ...fields }));
  const login = (state) => state.agents.find((agent) => agent.id === address)?.login;
  row("prompt", { input: "Fix it" });
  row("error", { output: "authentication_failed" });
  const data = await stateWhere(ui, "project=" + cfg.project, login, signal);
  assert.equal(login(data).name, "Claude Code");
  assert.equal(data.projectAttention, 1);
  row("prompt", { input: "Try again" });
  await stateWhere(ui, "project=" + cfg.project, (state) => !login(state), signal);
});

test("the composer's question answers with the command only when the CLI says there is no login", async (t) => {
  const bin = tempDir(t, "temmo-login-bin-");
  const cli = (loggedIn) => writeFileSync(join(bin, "claude"), `#!/bin/sh\necho '{"loggedIn":${loggedIn},"email":"someone@example.invalid"}'\n`, { mode: 0o755 });
  const { ui } = await setup(t, { env: { PATH: bin + ":" + process.env.PATH } });
  cli(false);
  assert.deepEqual(await (await post(ui, "login", { harness: "claude" })).json(), { login: { name: "Claude Code", command: "claude auth login" } });
  cli(true);
  assert.deepEqual(await (await post(ui, "login", { harness: "claude" })).json(), { login: null });
  assert.deepEqual(await (await post(ui, "login", { harness: "nothing" })).json(), { login: null });
});
