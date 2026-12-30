import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, cardFile, chooseLimit, readCard } from "../lib/limit-alert.ts";
import { CONTINUE_MESSAGE, runLimitPlans } from "../lib/limit-plan-tick.ts";
import { PLAN_DELAY_MS, cancelPlansFor } from "../lib/limit-plan.ts";
import { writeJson } from "../lib/store.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const SESSION = "aabbccddeeff0011";
const ADDRESS = `alice#${SESSION}`;
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };
const RESETS = 1_800_000_000_000 + 7_200_000;
const PICK = 1_800_000_000_000;
const DUE = RESETS + PLAN_DELAY_MS;
const KNOWN = { window: "five_hour", windowName: "5-hour", resetsAt: RESETS, verified: true, source: "test" };
const UNKNOWN = { ...KNOWN, resetsAt: null };

// A card with a wait-for-reset pick already made at PICK; the runner tick runs against it with an injected clock.
async function card(t, limit = KNOWN) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", XDG_CONFIG_HOME: startInFolder(tempDir(t, "temmo-start-place-")) });
  const cfg = loadConfig(env);
  const sent = await alertLimit({ ...cfg, session: SESSION }, { harness: "claude", limit, listed: async () => LISTED, available: () => ["codex"], send: async () => {} });
  await chooseLimit(cfg, { env, id: sent.id, label: WAIT_LABEL, start: async () => { throw new Error("wait must not start anything"); }, now: PICK });
  return { env, cfg, id: sent.id };
}

// The seams a due tick needs: one send capture, the member listed in the registry, no operator prompt recorded.
const deps = (sends, extra = {}) => ({ send: async (_cfg, target, body) => { sends.push([target, body]); }, sessions: () => [{ id: ADDRESS }], ...extra });
const tick = (env, cfg, now, seams) => runLimitPlans({ env, projects: [cfg], now, deps: seams });
test("a due plan sends its session the continuation message once", async (t) => {
  const { env, cfg, id } = await card(t);
  const sends = [];
  const result = await tick(env, cfg, DUE, deps(sends));
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
  assert.deepEqual(result.sent, [ADDRESS]);
  assert.deepEqual(readCard(cfg, id).plan, { dueAt: DUE, chosenAt: PICK, sent: { [ADDRESS]: DUE }, done: true });
});

test("a plan that is not yet due sends nothing and stays open", async (t) => {
  const { env, cfg, id } = await card(t);
  const sends = [];
  await tick(env, cfg, DUE - 1, deps(sends));
  assert.deepEqual(sends, []);
  const plan = readCard(cfg, id).plan;
  assert.equal(plan.done, undefined);
  assert.equal(plan.sent, undefined);
});

test("a restart finds the plan and never sends twice", async (t) => {
  const { env, cfg } = await card(t);
  const first = [];
  await tick(env, cfg, DUE, deps(first));
  assert.equal(first.length, 1);
  // A second runner boot reads the same card from disk: the done plan sends nothing again.
  const second = [];
  const result = await tick(env, cfg, DUE + 60_000, deps(second));
  assert.deepEqual(second, []);
  assert.deepEqual(result, { sent: [], completed: [] });
});

test("a cancelled session gets nothing at the reset", async (t) => {
  const { env, cfg, id } = await card(t);
  assert.deepEqual(await cancelPlansFor(cfg, ADDRESS), { removed: [id], busy: false });
  const sends = [];
  await tick(env, cfg, DUE, deps(sends));
  assert.deepEqual(sends, []);
  assert.ok(readCard(cfg, id).plan.canceled[ADDRESS], "the cancel mark stays on the card");
});

test("canceling one session sends the card's other session", async (t) => {
  const { env, cfg, id } = await card(t);
  const other = "1122334455667788";
  const card0 = readCard(cfg, id);
  writeJson(cardFile(cfg, id), { ...card0, sessions: [...card0.sessions, { peer: "alice", session: other, model: "", name: "", activity: "", cwd: "" }] });
  assert.deepEqual(await cancelPlansFor(cfg, ADDRESS), { removed: [id], busy: false });
  const sends = [];
  const result = await tick(env, cfg, DUE, deps(sends, { sessions: () => [{ id: ADDRESS }, { id: `alice#${other}` }] }));
  assert.deepEqual(sends, [[`alice#${other}`, CONTINUE_MESSAGE]]);
  assert.deepEqual(result.sent, [`alice#${other}`]);
});

test("an automatic plan survives the release path's skip mark", async (t) => {
  const { env, cfg, id } = await card(t);
  const plan = readCard(cfg, id).plan;
  writeJson(cardFile(cfg, id), { ...readCard(cfg, id), skipped: true, plan: { ...plan, auto: true } });
  const sends = [];
  const result = await tick(env, cfg, DUE, deps(sends));
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
  assert.deepEqual(result.sent, [ADDRESS]);
});

test("a card the operator skipped sends nothing", async (t) => {
  const { env, cfg, id } = await card(t);
  writeJson(cardFile(cfg, id), { ...readCard(cfg, id), skipped: true });
  const sends = [];
  await tick(env, cfg, DUE, deps(sends));
  assert.deepEqual(sends, []);
  assert.equal(readCard(cfg, id).plan.done, true);
});

test("a session the operator typed into after the pick is skipped", async (t) => {
  const { env, cfg, id } = await card(t);
  const sends = [];
  const result = await tick(env, cfg, DUE, deps(sends, { promptAt: () => PICK + 1 }));
  assert.deepEqual(sends, []);
  assert.deepEqual(result.completed, [id]);
  assert.equal(readCard(cfg, id).plan.done, true);
});

test("a session the runner moved on is skipped", async (t) => {
  const { env, cfg, id } = await card(t);
  const sends = [];
  const seams = deps(sends, { owned: () => ({ v: 1, label: SESSION, status: "idle", updatedAt: PICK, replacedBy: "alice#1111222233334444" }) });
  await tick(env, cfg, DUE, seams);
  assert.deepEqual(sends, []);
  assert.equal(readCard(cfg, id).plan.done, true);
});

test("a card whose sessions were replaced sends nothing", async (t) => {
  const { env, cfg, id } = await card(t);
  writeJson(cardFile(cfg, id), { ...readCard(cfg, id), replacedBy: ["aabbccddeeff0022"] });
  const sends = [];
  await tick(env, cfg, DUE, deps(sends));
  assert.deepEqual(sends, []);
  assert.equal(readCard(cfg, id).plan.done, true);
});

test("a session that is gone sends nothing", async (t) => {
  const { env, cfg, id } = await card(t);
  const sends = [];
  // No owned record and no registry entry: the default seams see a session that no longer exists.
  await tick(env, cfg, DUE, { send: async (_cfg, target, body) => { sends.push([target, body]); } });
  assert.deepEqual(sends, []);
  assert.equal(readCard(cfg, id).plan.done, true);
});

test("an already running session is skipped", async (t) => {
  const { env, cfg, id } = await card(t);
  const sends = [];
  const seams = deps(sends, { owned: () => ({ v: 1, label: SESSION, status: "running", updatedAt: PICK }) });
  await tick(env, cfg, DUE, seams);
  assert.deepEqual(sends, []);
  assert.equal(readCard(cfg, id).plan.done, true);
});

test("an unknown reset time stores no plan and sends nothing", async (t) => {
  const { env, cfg, id } = await card(t, UNKNOWN);
  const sends = [];
  await tick(env, cfg, DUE, deps(sends));
  assert.deepEqual(sends, []);
  assert.equal(readCard(cfg, id).plan, undefined);
});
