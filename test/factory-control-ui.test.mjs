// The factory control: what /api/factory and /api/factory-status take and answer, the state each project row carries, and
// what the sheet renders.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadConfig } from "../lib/config.ts";
import { factorySwitch } from "../lib/factory-switch.ts";
import { isProjectPaused, setProjectPaused } from "../lib/project-pause.ts";
import { statusParts } from "../web/lib/factory-state.js";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const NY = "America/New_York";
const WINDOW = { days: [1, 2, 3, 4, 5], start: "22:00", end: "06:00" };
const STATUS = {
  state: "running", ticks: true, starts: true, held: false, runs: { inFlight: 1, cap: 2 },
  today: { runs: 3, ceiling: 8, resetsAt: Date.parse("2026-12-23T05:00:00Z") }, plan: null, timeZone: NY,
};

async function renderer() {
  await swc.loadBindings();
  const { code } = await swc.transform(readFileSync(new URL("../web/app/factory-control.tsx", import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const require = createRequire(import.meta.url);
  const local = { "@/lib/utils": { cn: (...names) => names.filter(Boolean).join(" ") }, "@/lib/factory-state": await import("../web/lib/factory-state.js") };
  const exports = {};
  new Function("require", "exports", code)((name) => local[name] ?? require(name), exports);
  return (status) => renderToStaticMarkup(createElement(exports.FactoryForm, { status, busy: false, error: "", save: async () => true }));
}

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "temmo-factory-control-");
  const xdg = tempDir(t, "temmo-xdg-");
  const env = { ...peerEnv(fake, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const cfg = loadConfig(env);
  const ui = createUi({ cfg, env });
  t.after(() => ui.close());
  const post = async (body) => {
    const response = await ui.handle(new Request(`${base}/api/factory`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }) }), "factory");
    return { status: response.status, body: await response.json() };
  };
  const get = async (project) => {
    const response = await ui.factoryStatus(new Request(`${base}/api/factory-status?project=${project}`));
    return { status: response.status, body: await response.json() };
  };
  const snapshot = async () => {
    const ctrl = new AbortController();
    const stream = sse(ui.events(new Request(`${base}/api/events`, { signal: ctrl.signal })));
    const { data } = (await stream.next()).value;
    ctrl.abort();
    return data;
  };
  return { cfg, env, post, get, snapshot };
}

test("the API sets each state and the limits, and refuses what it cannot run", async (t) => {
  const { cfg, post, get, snapshot } = await setup(t);
  assert.equal((await get("missing")).status, 404);
  assert.equal((await get("demo")).body.factory.state, "off");
  assert.equal((await post({ state: "paused" })).status, 400);
  assert.match((await post({ state: "scheduled" })).body.error, /window/i);
  const saved = await post({ state: "scheduled", plan: { timeZone: NY, window: WINDOW, runsPerDay: 4 } });
  assert.equal(saved.status, 200);
  assert.deepEqual([saved.body.factory.state, saved.body.factory.today.ceiling, saved.body.factory.timeZone], ["scheduled", 4, NY]);
  assert.equal(typeof saved.body.factory.changesAt, "number");
  assert.equal((await post({ plan: { timeZone: NY, window: null, runsPerDay: null } })).status, 400, "a scheduled factory keeps a window");
  assert.equal((await post({ plan: { timeZone: "Nowhere", window: WINDOW, runsPerDay: 4 } })).status, 400);
  assert.equal((await post({ state: "running" })).body.factory.state, "running");
  assert.equal((await post({ state: "draining" })).body.factory.state, "draining");
  assert.equal(isProjectPaused(cfg), true);
  const data = await snapshot();
  assert.deepEqual(data.factories.demo, { state: "draining", held: true });
  assert.equal(data.projects[0].paused, true);
  assert.equal(data.factoryStatus.state, "draining");
  assert.deepEqual(data.factoryStatus.plan.window, WINDOW, "switching states keeps the window");
});

test("on an Off project the API refuses Draining, and holds and allows new sessions without turning the factory on", async (t) => {
  const { cfg, env, post, get } = await setup(t);
  const untouched = () => assert.equal(factorySwitch(cfg), undefined, "the factory switch is untouched");
  for (const defaults of [{}, { factory: true }]) {
    writeFileSync(path.join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify(defaults));
    const refused = await post({ state: "draining" });
    assert.deepEqual([refused.status, /not running/.test(refused.body.error)], [409, true]);
    assert.equal(isProjectPaused(cfg), false);
    untouched();
    const held = (await post({ held: true })).body.factory;
    assert.deepEqual([held.state, held.held, isProjectPaused(cfg)], ["off", true, true]);
    untouched();
    const allowed = (await post({ held: false })).body.factory;
    assert.deepEqual([allowed.state, allowed.held, isProjectPaused(cfg)], ["off", false, false]);
    untouched();
  }
  assert.equal((await post({ held: "yes" })).status, 400);
  assert.equal((await get("demo")).body.factory.state, "off");
});

test("a default-on project nothing ticks shows Off, and an old pause on it shows as held", async (t) => {
  const { cfg, env, get } = await setup(t);
  writeFileSync(path.join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ factory: true }));
  setProjectPaused(cfg, true);
  const { factory } = (await get("demo")).body;
  assert.deepEqual([factory.state, factory.held], ["off", true]);
});

test("the status line names runs, ceiling and the next window change", () => {
  assert.deepEqual(statusParts(STATUS), ["1 of 2 runs in flight", "3 of 8 today"]);
  assert.deepEqual(statusParts({ ...STATUS, today: { ...STATUS.today, ceiling: null } }), ["1 of 2 runs in flight", "3 today, no ceiling"]);
  assert.equal(statusParts({ ...STATUS, today: { ...STATUS.today, runs: 8 } }).at(-1), "ceiling reached until Wed 00:00");
  const scheduled = { ...STATUS, state: "scheduled", changesAt: Date.parse("2026-12-23T03:00:00Z") };
  assert.equal(statusParts({ ...scheduled, starts: false })[0], "closed until Tue 22:00");
  assert.equal(statusParts(scheduled)[0], "open until Tue 22:00");
});

test("the sheet offers four states, shows the window only when Scheduled, and offers Draining or a hold on new sessions, whichever fits", async () => {
  const render = await renderer();
  const running = render(STATUS);
  assert.deepEqual([...running.matchAll(/role="radio"[^>]*aria-checked="(\w+)"|aria-checked="(\w+)"[^>]*role="radio"/g)].map((m) => m[1] ?? m[2]), ["false", "false", "true", "false"]);
  assert.doesNotMatch(running, /Opens/);
  assert.doesNotMatch(running, /Allow new sessions/);
  const scheduled = render({ ...STATUS, state: "scheduled", plan: { timeZone: NY, window: WINDOW, runsPerDay: 8 } });
  assert.match(scheduled, /Closes next day/);
  const DISABLED = / (?:aria-|data-)?disabled="/;
  const drainingRadio = (html) => /<[^>]*role="radio"[^>]*>(?:(?!role="radio").)*?Draining/.exec(html)[0];
  assert.doesNotMatch(drainingRadio(running), DISABLED);
  const closed = { ...STATUS, state: "scheduled", starts: false, plan: { timeZone: NY, window: WINDOW, runsPerDay: 8 } };
  for (const idle of [{ ...STATUS, state: "off", starts: false }, closed]) {
    const free = render(idle);
    assert.match(drainingRadio(free), DISABLED);
    assert.match(free, /Draining is unavailable: the factory is not running/);
    assert.match(free, /Hold new sessions/);
    assert.match(render({ ...idle, held: true }), /Allow new sessions/);
  }
});
