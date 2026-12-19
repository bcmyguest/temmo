// GET /api/factory-home?project=<name>: one project's Factory Home from its task store, its runs and its runner schedules.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadProjects } from "../lib/config.ts";
import { addTask, askTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8797";
const NOW = new Date(2026, 11, 17, 15, 30).getTime();

async function setup(t, { auth = null, schedules } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-factory-home-");
  const root = path.join(home, "demo");
  const other = path.join(home, "plain");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  mkdirSync(other);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([
    { root, project: "demo", url: fake.url, peers: "claude" },
    { root: other, project: "plain", url: fake.url, peers: "claude" },
  ]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha", status: "review" }, NOW - 1000);
  addTask(doc, { id: "beta", title: "Beta", status: "review" }, NOW - 1000);
  askTask(doc, "alpha", { text: "Merge #12? It touches auth.", options: ["Merge", "Hold"], by: "merge-sweep" }, NOW - 500);
  doc.tasks.find((task) => task.id === "alpha").progress.push(
    { at: NOW - 400, by: "lane", text: "PR #12 https://github.com/o/r/pull/12 opened" },
    { at: NOW - 300, by: "reviewer", text: "approved " + "c".repeat(40) },
  );
  askTask(doc, "beta", { text: "Which schema?", options: ["x", "y"], by: "claude#aabbccddeeff0011" }, NOW - 500);
  writeStore(taskStoreFile("demo", env), doc);
  const listed = schedules ?? [
    { name: "demo-factory", everyMs: 600_000, cwd: root, command: ["node", "runner/factory-tick.mjs"], last: { status: "SUCCESS", scheduledTime: "2026-12-17T15:20:00.000Z" }, nextRun: "2026-12-17T15:40:00.000Z" },
    { name: "plain-prune", everyMs: 3_600_000, cwd: other, command: ["temmo", "prune"], last: null, nextRun: "2026-12-17T16:00:00.000Z" },
  ];
  const runner = () => ({ schedules: async () => (listed === "offline" ? Promise.reject(new Error("ECONNREFUSED")) : { status: 200, body: { schedules: listed } }) });
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, auth, runner, now: () => NOW });
  t.after(() => ui.close());
  return { ui };
}

const get = (ui, query, headers = {}) => ui.factoryHome(new Request(`${base}/api/factory-home${query}`, { headers }));

test("GET /api/factory-home returns the project's merge questions and only its own schedules", async (t) => {
  const { ui } = await setup(t);
  const response = await get(ui, "?project=demo");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.needsYou, [{ id: "alpha", title: "Alpha", question: "Merge #12? It touches auth.", options: ["Merge", "Hold"] }]);
  assert.deepEqual(body.inProgress, []);
  assert.deepEqual(body.nextToMerge, [{ id: "alpha", title: "Alpha", head: "c".repeat(40), pr: 12, url: "https://github.com/o/r/pull/12" }]);
  assert.deepEqual(body.today, { merged: 0, bounced: 0, released: 0, failed: 0 });
  assert.deepEqual(body.automations, [{ name: "demo-factory", everyMinutes: 10, last: { status: "SUCCESS", at: "2026-12-17T15:20:00.000Z" }, next: "2026-12-17T15:40:00.000Z" }]);
  assert.equal(body.runner, "up");
});

test("GET /api/factory-home still answers with the task sections when the runner is offline", async (t) => {
  const { ui } = await setup(t, { schedules: "offline" });
  const body = await (await get(ui, "?project=demo")).json();
  assert.equal(body.runner, "offline");
  assert.deepEqual(body.automations, []);
  assert.equal(body.needsYou.length, 1);
});

test("GET /api/factory-home refuses an unknown project and a caller who is not signed in", async (t) => {
  const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: "alice" } : null) };
  const { ui } = await setup(t, { auth });
  assert.equal((await get(ui, "?project=demo")).status, 401);
  assert.equal((await get(ui, "?project=missing", { "x-test-login": "alice" })).status, 400);
  assert.equal((await get(ui, "?project=demo", { "x-test-login": "alice" })).status, 200);
});
