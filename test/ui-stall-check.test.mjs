// Check again on a session marked offline: the UI asks the runner and reports what it found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { stalledTurns } from "../web/lib/session-state.js";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const NATIVE = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e";
const LABEL = sessionLabel(NATIVE);
const ADDRESS = `opencode#${LABEL}`;
const base = "http://127.0.0.1:8798";

async function check(t, answer, owned = true) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfgEnv = peerEnv(fake, { peer: "operator", TEMMO_PEERS: "opencode", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = loadConfig(cfgEnv);
  const registry = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(registry, { recursive: true });
  writeState(join(registry, `${ADDRESS}.json`), { id: ADDRESS, sessionId: NATIVE, cwd: "/tmp", harness: "opencode", seenAt: Date.now() });
  if (owned) writeOwned(cfg, { label: LABEL, address: ADDRESS, harness: "opencode", model: "box/m", nativeId: NATIVE, project: cfg.project, status: "running", run: { id: "r1" }, approvals: [], down: { reason: "model box/m refused the connection", at: 1, model: true } });
  const asked = [];
  const ui = createUi({ cfg, env: cfgEnv, runner: () => ({ check: async (address) => { asked.push(address); return answer(); } }) });
  t.after(() => ui.close());
  const response = await ui.handle(new Request(`${base}/api/check`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: cfg.project, target: ADDRESS }),
  }), "check");
  return { status: response.status, body: await response.json(), asked };
}

test("a check reports whether the session is back", async (t) => {
  const back = await check(t, () => ({ status: 200, body: { status: "online", detail: "model box/m answers again" } }));
  assert.deepEqual([back.status, back.body, back.asked], [200, { status: "Online", detail: "model box/m answers again" }, [ADDRESS]]);
  const still = await check(t, () => ({ status: 200, body: { status: "offline", detail: "model box/m refused the connection" } }));
  assert.deepEqual(still.body, { status: "Still offline", detail: "model box/m refused the connection" });
});

test("a refusal, a stopped runner and a session the runner does not hold are errors", async (t) => {
  assert.equal((await check(t, () => ({ status: 409, body: { error: "it is moving to another model" } }))).status, 409);
  assert.equal((await check(t, () => { throw new Error("no socket"); })).status, 503);
  const terminal = await check(t, () => ({ status: 200, body: {} }), false);
  assert.deepEqual([terminal.status, terminal.asked], [404, []]);
});

test("the project chat lists only your own threads with a stalled turn", () => {
  const down = { offlineReason: "no harness activity", online: false, runnerStatus: "running", moveFrom: "codex" };
  const agents = [{ id: "a", ...down }, { id: "idle", ...down, runnerStatus: "idle" }, { id: "role", ...down, moveFrom: undefined }, { id: "back", ...down, online: true }, { id: "fine", online: true }];
  assert.deepEqual(stalledTurns(agents).map((agent) => agent.id), ["a"]);
  assert.deepEqual(stalledTurns(undefined), []);
});
