// A machine where temmo has never run — no projects.json, no defaults.json, no TEMMO_PROJECT — still starts the
// UI: every route answers, and Home streams an empty project list until the first project is added. A config
// that names a project or a peer but is disabled still refuses the start, so a misconfiguration is not hidden.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { ui } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const INSTANCE = Symbol.for("temmo.ui");

// The env of a fresh machine, with every key the test touches restored when it ends. The dispatcher stays off:
// the test has no runner to deliver to.
function freshMachine(t, extra = {}) {
  const home = tempDir(t, "temmo-fresh-home-");
  const workspace = tempDir(t, "temmo-fresh-workspace-");
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    TEMMO_UI_WORKSPACE: workspace,
    TEMMO_DISPATCH: "off",
    ...extra,
  };
  mkdirSync(env.XDG_CONFIG_HOME, { recursive: true });
  const before = {};
  for (const key of new Set([...Object.keys(env), ...Object.keys(process.env).filter(name => name.startsWith("TEMMO_"))])) before[key] = process.env[key];
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  for (const key of Object.keys(process.env)) if (key.startsWith("TEMMO_")) delete process.env[key];
  Object.assign(process.env, env);
}

test("a fresh machine answers the console's bootstrap stream with an empty project list", async (t) => {
  freshMachine(t);
  Reflect.deleteProperty(globalThis, INSTANCE);
  // Used to throw "set TEMMO_PROJECT and TEMMO_PEER to enable", which made every route bundle answer 500.
  const instance = ui();
  t.after(() => { instance.close(); Reflect.deleteProperty(globalThis, INSTANCE); });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  // The exact request the console opens on load (web/app/chat-api.js).
  const response = instance.events(new Request(`${base}/api/events?frames=agui&rows=1&view=home`, { signal: ctrl.signal }));
  assert.equal(response.status, 200);
  const data = await firstUpdate(response, "state", ctrl.signal, 10_000);
  assert.deepEqual(data.projects, []);
  assert.deepEqual(data.projectCounts, {});
  assert.deepEqual(data.autoProjects, []);
  assert.deepEqual(data.closedProjects, []);
  assert.deepEqual(data.agents, []);
  assert.deepEqual(data.messages, []);
  assert.deepEqual(data.decisions, []);
  assert.deepEqual(data.tasks.tasks, []);

  // The other bootstrap reads answer normally too, never 500.
  const me = await instance.auth(new Request(`${base}/api/auth/me`), "me");
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { enabled: false, user: null });
  const permission = await instance.permissionDefault(new Request(`${base}/api/permission-default`));
  assert.equal(permission.status, 200);
  assert.deepEqual((await permission.json()).projects, []);
  // A project that does not exist is a clean 400, not a crash.
  const unknown = instance.events(new Request(`${base}/api/events?project=nope&view=home`));
  assert.equal(unknown.status, 400);
  assert.deepEqual(await unknown.json(), { error: "Unknown project" });
});

test("a machine with no project yet takes a project added after the start", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  freshMachine(t);
  Reflect.deleteProperty(globalThis, INSTANCE);
  const instance = ui();
  t.after(() => { instance.close(); Reflect.deleteProperty(globalThis, INSTANCE); });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const response = instance.events(new Request(`${base}/api/events?frames=agui&rows=1&view=home`, { signal: ctrl.signal }));
  assert.equal(response.status, 200);
  assert.deepEqual((await firstUpdate(response, "state", ctrl.signal, 10_000)).projects, []);
  // The refresh the process-wide ui() runs every REFRESH_MS adds an auto-joined repo; the same list does it here.
  process.env.TEMMO_URL = fake.url;
  const cfg = loadConfig({ ...process.env, TEMMO_PROJECT: "added", TEMMO_PEER: "alice" }, { cwd: process.env.TEMMO_UI_WORKSPACE });
  assert.equal(cfg.enabled, true);
  assert.equal(instance.refresh([cfg]), 1);
  const later = instance.events(new Request(`${base}/api/events?frames=agui&rows=1&view=home`, { signal: ctrl.signal }));
  assert.equal(later.status, 200);
  const state = await firstUpdate(later, "state", ctrl.signal, 10_000);
  assert.deepEqual(state.projects.map(item => item.id), ["added"]);
});

test("a config that names a project but is disabled still refuses the start", (t) => {
  freshMachine(t, { TEMMO_PROJECT: "halfway", TEMMO_PEER: "" });
  Reflect.deleteProperty(globalThis, INSTANCE);
  // The empty list is for a machine with nothing configured; a half-configured one must say why it stops.
  assert.throws(() => ui(), /set TEMMO_PROJECT and TEMMO_PEER to enable/);
  Reflect.deleteProperty(globalThis, INSTANCE);
});
