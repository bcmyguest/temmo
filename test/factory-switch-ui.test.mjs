import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { factoryOn } from "../lib/factory-switch.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8796";

test("a project with a factory schedule shows its switch, and the factory action flips it", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "temmo-factory-ui-");
  const other = tempDir(t, "temmo-factory-ui-other-");
  const xdg = tempDir(t, "temmo-xdg-");
  const env = { ...peerEnv(fake, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }, { project: "plain", root: other }]));
  writeFileSync(path.join(xdg, "temmo", "defaults.json"), JSON.stringify({ factory: false }));
  writeFileSync(path.join(xdg, "temmo", "schedules.json"), JSON.stringify([
    { name: "demo-factory", everyMinutes: 10, cwd: root, command: ["node", "/opt/temmo/runner/factory-tick.mjs"], timeoutSec: 540 },
    { name: "plain-prune", everyMinutes: 60, cwd: other, command: ["temmo", "prune"], timeoutSec: 600 },
  ]));
  const cfg = loadConfig(env);
  const ui = createUi({ cfg, projects: [cfg, loadConfig({ ...env, TEMMO_PROJECT: "plain" })], env });
  t.after(() => ui.close());

  const post = (action, body) => ui.handle(new Request(`${base}/api/${action}`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), action);
  async function projects() {
    const ctrl = new AbortController();
    const stream = sse(ui.events(new Request(`${base}/api/events`, { signal: ctrl.signal })));
    const first = (await stream.next()).value;
    ctrl.abort();
    return Object.fromEntries(first.data.projects.map(p => [p.id, p]));
  }

  const before = await projects();
  assert.equal(before.demo.factory, false);
  assert.equal("factory" in before.plain, false);
  assert.equal((await post("factory", { project: "demo", on: "yes" })).status, 400);
  assert.equal((await post("factory", { project: "missing", on: true })).status, 400);
  assert.equal((await post("factory", { project: "demo", on: true })).status, 200);
  assert.equal((await projects()).demo.factory, true);
  assert.equal(factoryOn(cfg, env), true);
  assert.equal((await post("factory", { project: "demo", on: false })).status, 200);
  assert.equal((await projects()).demo.factory, false);
});
