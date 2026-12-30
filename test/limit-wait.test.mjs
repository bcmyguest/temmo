// The automatic wait branch (lib/limit-wait.ts) from the outside: defaults.json "limitAction": "wait" in a scratch
// HOME, alertLimit with a counted fake start and the fake bus, then the runner tick through the REAL sendMessage.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { alertLimit, readCard } from "../lib/limit-alert.ts";
import { autoWait } from "../lib/limit-wait.ts";
import { CONTINUE_MESSAGE, runLimitPlans } from "../lib/limit-plan-tick.ts";
import { writeJson } from "../lib/store.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "aabbccddeeff0011";
const OTHER = "1122334455667788";
const ADDRESS = `alice#${SESSION}`;
const ADDRESS2 = `alice#${OTHER}`;
const RESETS = 1_800_000_000_000 + 7_200_000;
const NOW = RESETS - 3_600_000;
const DUE = RESETS + 60_000;
const KNOWN = { window: "five_hour", windowName: "5-hour", resetsAt: RESETS, wording: true, verified: true, source: "test" };
const UNKNOWN = { ...KNOWN, resetsAt: null };
const CONTINUES = /Usage limit: .* continues at \d{2}:\d{2}\./;
const CURSOR = { fallback: "cursor:deepseek-v41-flash-1017-high", listed: async () => ({}), available: () => ["cursor"] };

// A scratch HOME with defaults.json choosing the limit action (null: no file at all), a counted fake start, and the
// fake bus: what an automatic report meets from the outside.
async function setup(t, action) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-");
  if (action) writeJson(join(home, ".config", "temmo", "defaults.json"), { limitAction: action });
  // The project chooses its folder for a start, so the replacement needs no sandbox.
  const env = peerEnv(fake, { peer: "alice", HOME: home, XDG_CONFIG_HOME: startInFolder(home) });
  const cfg = loadConfig(env);
  const calls = [];
  const start = async (_cfg, args) => { calls.push(args); return { status: "started", detail: "cursor started", session: "cursor#0123456789abcdef" }; };
  const lines = () => fake.state.publishes.filter((p) => CONTINUES.test(p.message)).length;
  return { fake, env, cfg, calls, start, lines };
}

const waitReport = (s, session, limit = KNOWN, extra = {}) => alertLimit({ ...s.cfg, session },
  { harness: "claude", limit, env: s.env, now: NOW, auto: true, start: s.start, listed: async () => ({}), available: () => [], ...extra });

test("wait: an automatic report stores the plan, posts one line and starts nothing", async (t) => {
  const s = await setup(t, "wait");
  const result = await waitReport(s, SESSION);
  assert.equal(result.status, "waiting");
  assert.deepEqual(s.calls, []);
  assert.equal(s.lines(), 1);
  const plan = readCard(s.cfg, result.id).plan;
  assert.equal(plan.auto, true);
  assert.equal(plan.dueAt, DUE);
  assert.ok(plan.notified[ADDRESS], "the reporting session is marked as told");
});

test("wait: the due plan continues the session through the real bus", async (t) => {
  const s = await setup(t, "wait");
  const result = await waitReport(s, SESSION);
  assert.equal(result.status, "waiting");
  // No send seam: the tick sends through the REAL sendMessage onto the fake bus, registry seams aside.
  const run = await runLimitPlans({ env: s.env, now: DUE, projects: [s.cfg], deps: { owned: () => ({}), sessions: () => [{ id: ADDRESS }] } });
  assert.deepEqual(run.sent, [ADDRESS]);
  // sendMessage wraps the body in a wire envelope; the continuation text rides inside it.
  assert.ok(s.fake.state.publishes.some((p) => p.message.includes(CONTINUE_MESSAGE)), "the continuation reached the bus");
  assert.equal(s.lines(), 1);
  const plan = readCard(s.cfg, result.id).plan;
  assert.equal(plan.done, true);
  assert.ok(plan.sent[ADDRESS]);
});

test("wait: an unknown reset starts the replacement as today", async (t) => {
  const s = await setup(t, "wait");
  const result = await waitReport(s, SESSION, UNKNOWN, CURSOR);
  assert.equal(result.status, "started");
  assert.equal(s.calls.length, 1);
  assert.equal(readCard(s.cfg, result.id).plan, undefined);
});

test("replace: without the setting a known reset still starts the replacement", async (t) => {
  const s = await setup(t, null);
  const result = await waitReport(s, SESSION, KNOWN, CURSOR);
  assert.equal(result.status, "started");
  assert.equal(s.calls.length, 1);
  assert.equal(readCard(s.cfg, result.id).plan, undefined);
});

test("wait: a repeated report from the same session is a duplicate and posts no second line", async (t) => {
  const s = await setup(t, "wait");
  const first = await waitReport(s, SESSION);
  const second = await waitReport(s, SESSION);
  assert.equal(first.status, "waiting");
  assert.equal(second.status, "duplicate");
  assert.deepEqual(s.calls, []);
  assert.equal(s.lines(), 1);
});

test("wait: a second session joining the card gets its own entry, line and continuation", async (t) => {
  const s = await setup(t, "wait");
  const first = await waitReport(s, SESSION);
  const second = await waitReport(s, OTHER);
  assert.equal(first.status, "waiting");
  assert.equal(second.status, "waiting");
  assert.equal(s.lines(), 2);
  // The joined card carries the plan on: both sessions are marked told, and the tick continues both.
  const plan = readCard(s.cfg, second.id).plan;
  assert.ok(plan.notified[ADDRESS] && plan.notified[ADDRESS2]);
  const run = await runLimitPlans({ env: s.env, now: DUE, projects: [s.cfg], deps: { owned: () => ({}), sessions: () => [{ id: ADDRESS }, { id: ADDRESS2 }] } });
  assert.deepEqual([...run.sent].sort(), [ADDRESS, ADDRESS2].sort());
  assert.equal(s.fake.state.publishes.filter((p) => p.message.includes(CONTINUE_MESSAGE)).length, 2);
});

test("wait: a second automatic report for a session already told posts no line again", async (t) => {
  const s = await setup(t, "wait");
  const result = await waitReport(s, SESSION);
  const posts = [];
  const again = await autoWait({ ...s.cfg, session: SESSION }, { id: result.id }, { send: async (...args) => { posts.push(args[2]); }, env: s.env, now: NOW });
  assert.equal(again.status, "waiting");
  assert.equal(again.line, undefined);
  assert.deepEqual(posts, []);
  assert.equal(s.lines(), 1);
});
