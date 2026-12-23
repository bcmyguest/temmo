// The factory sheet's extras: the next tick read from the runner's own schedule, and the run limit and lanes it saves.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, loadProjects } from "../lib/config.ts";
import { setFactoryState } from "../lib/factory-switch.ts";
import { listenControl } from "../runner/control.ts";
import { nextTickText, saveLimits } from "../web/lib/factory-state.js";
import { nextFactoryTick } from "../web/server/schedules.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const NEXT = "2030-01-01T00:10:00.000Z";
const at = Date.parse(NEXT);
const MIN = 60_000;
const TICK = ["node", "/x/runner/factory-tick.mjs"];

async function setup(t, { listed = [], entries = [] } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "temmo-factory-sheet-");
  const xdg = tempDir(t, "temmo-xdg-");
  const socket = path.join(tempDir(t, "temmo-sock-"), "runner.sock");
  const env = { ...peerEnv(fake, { peer: "alice" }), XDG_CONFIG_HOME: xdg, TEMMO_RUNNER_SOCKET: socket };
  const file = (name) => path.join(xdg, "temmo", name);
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(file("projects.json"), JSON.stringify([{ project: "demo", root }]));
  writeFileSync(file("schedules.json"), JSON.stringify(entries.map((entry) => ({ cwd: root, ...entry }))));
  const cfg = loadConfig(env);
  const control = await listenControl({ schedules: () => ({ schedules: listed.map((entry) => ({ cwd: root, ...entry })), configError: [] }) }, socket);
  let open = true;
  const stop = async () => { if (open) { open = false; await control.close(); } };
  t.after(stop);
  const ui = createUi({ cfg, env });
  t.after(() => ui.close());
  const status = async () => (await (await ui.factoryStatus(new Request(`${base}/api/factory-status?project=demo`))).json()).factory;
  const post = async (body) => (await (await ui.handle(new Request(`${base}/api/factory`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }) }), "factory")).json()).factory;
  const request = (url, init = {}) => ui.concurrency(new Request(base + url, { ...init, headers: { Origin: base, ...init.headers } }));
  return { cfg: { ...cfg, root }, env, socket, stop, status, post, request, defaults: file("defaults.json") };
}

const factories = { name: "factories", everyMs: 10 * MIN, nextRun: NEXT, cwd: "/checkout", command: ["node", "/checkout/runner/factory-ticks.mjs"] };

test("the next tick is the runner's next run of the schedule that ticks the project", async (t) => {
  const s = await setup(t, { listed: [{ name: "pm", everyMs: MIN, nextRun: "2030-01-01T00:01:00.000Z", command: ["node", "pm.mjs"] }, factories] });
  assert.equal((await s.status()).tick, undefined, "an Off factory has no tick to wait for");
  assert.deepEqual((await s.post({ state: "running" })).tick, { at, everyMs: 10 * MIN });
  const status = await s.status();
  assert.deepEqual([status.tick, status.lanes, status.runs.cap], [{ at, everyMs: 10 * MIN }, 3, 1]);
  await s.stop();
  assert.match((await s.status()).tick.problem, /runner/, "no guess when the runner does not answer");
});

test("a schedules.json entry ticks its own project, and a paused one leaves it with no tick", async (t) => {
  const own = { name: "demo-factory", command: TICK };
  const s = await setup(t, { entries: [{ ...own, everyMinutes: 30 }], listed: [factories, { ...own, everyMs: 30 * MIN, nextRun: "2030-01-01T00:30:00.000Z" }] });
  setFactoryState(s.cfg, "running", s.env);
  assert.deepEqual(await nextFactoryTick(s.cfg, { env: s.env, socket: s.socket }), { at: at + 20 * MIN, everyMs: 30 * MIN });
  const paused = await setup(t, { entries: [{ ...own, everyMinutes: 30, disabled: true }], listed: [factories] });
  assert.match((await nextFactoryTick(paused.cfg, { env: paused.env, socket: paused.socket })).problem, /schedule/);
});

test("the next tick reads in whole minutes and rolls over to the following tick", () => {
  const tick = { at, everyMs: 10 * MIN };
  assert.equal(nextTickText(tick, at - 5 * MIN), "Next tick in about 5 min");
  assert.equal(nextTickText(tick, at - 20_000), "Next tick in less than a minute");
  assert.equal(nextTickText(tick, at + 3 * MIN), "Next tick in about 7 min");
  assert.equal(nextTickText({ at, everyMs: 180 * MIN }, at - 125 * MIN), "Next tick in about 2 h 5 min");
  assert.equal(nextTickText({ problem: "the runner is offline" }, at), "Next tick unknown: the runner is offline");
});

test("saving the run limit and lanes keeps the other limits, and refuses to drop a broken one", async (t) => {
  const s = await setup(t);
  const read = () => JSON.parse(readFileSync(s.defaults, "utf8"));
  writeFileSync(s.defaults, JSON.stringify({ factory: true, concurrency: { teamRuns: 4, starts: { claude: 2 } } }));
  assert.equal(await saveLimits({ factoryRuns: 2 }, s.request), "");
  assert.deepEqual(read(), { factory: true, concurrency: { factoryRuns: 2, teamRuns: 4, starts: { claude: 2 } } }, "an unset lane count stays unset");
  assert.equal(await saveLimits({ factoryRuns: null, lanes: 5 }, s.request), "");
  assert.deepEqual(read().concurrency, { teamRuns: 4, lanes: 5, starts: { claude: 2 } }, "an empty field goes back to the default");
  assert.equal((await s.status()).lanes, 5);
  assert.match(await saveLimits({ lanes: 99 }, s.request), /1 to 8/);
  writeFileSync(s.defaults, JSON.stringify({ concurrency: { teamRuns: "many" } }));
  assert.match(await saveLimits({ lanes: 2 }, s.request), /teamRuns/);
  assert.deepEqual(read(), { concurrency: { teamRuns: "many" } });
});

test("the status route reads a project's own schedule entry", async (t) => {
  const own = { name: "demo-factory", command: TICK };
  const s = await setup(t, { entries: [{ ...own, everyMinutes: 30 }], listed: [factories, { ...own, everyMs: 30 * MIN, nextRun: "2030-01-01T00:30:00.000Z" }] });
  // Loaded as the server loads it, so the project knows its root.
  const [cfg] = loadProjects(s.env, { host: "operator" });
  setFactoryState(cfg, "running", s.env);
  const ui = createUi({ cfg, env: s.env });
  t.after(() => ui.close());
  const { factory } = await (await ui.factoryStatus(new Request(`${base}/api/factory-status?project=demo`))).json();
  assert.deepEqual(factory.tick, { at: at + 20 * MIN, everyMs: 30 * MIN });
});

test("a server that does not report problems is named as old, and nothing is written", async () => {
  const methods = [];
  const old = async (url, { method = "GET" }) => { methods.push(method); return Response.json({ limits: { lanes: 3 } }); };
  assert.match(await saveLimits({ lanes: 2 }, old), /older than this page/);
  assert.deepEqual(methods, ["GET"]);
});
