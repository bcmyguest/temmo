import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, cardFile, chooseLimit, readCard } from "../lib/limit-alert.ts";
import { PLAN_DELAY_MS, cancelPlansFor } from "../lib/limit-plan.ts";
import { sessionDetails } from "../web/server/session-details.ts";
import { limitPlanApi } from "../web/server/limit-plan-api.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const SESSION = "aabbccddeeff0011";
const ADDRESS = `alice#${SESSION}`;
const BASE = "http://127.0.0.1:8795";
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };
const RESETS = 1_800_000_000_000 + 7_200_000;
const KNOWN = { window: "five_hour", windowName: "5-hour", resetsAt: RESETS, verified: true, source: "test" };

// A session with an open wait-for-reset plan, on a scratch state dir the test env points at.
async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", XDG_CONFIG_HOME: startInFolder(tempDir(t, "temmo-start-place-")) });
  const cfg = loadConfig(env);
  const sent = await alertLimit({ ...cfg, session: SESSION }, { harness: "claude", limit: KNOWN, listed: async () => LISTED, available: () => ["codex"], send: async () => {} });
  await chooseLimit(cfg, { env, id: sent.id, label: WAIT_LABEL, start: async () => { throw new Error("wait must not start anything"); }, now: Date.now() });
  return { env, cfg, id: sent.id };
}

const post = (env, body, headers = { Origin: BASE, "content-type": "application/json" }) =>
  limitPlanApi(new Request(`${BASE}/api/limit-plan`, { method: "POST", headers, body: JSON.stringify(body) }), env);
test("the viewed session's details carry the open plan's time", async (t) => {
  const { env, cfg } = await setup(t);
  const view = sessionDetails(cfg, ADDRESS, null);
  assert.equal(view.limitPlan?.at, RESETS + PLAN_DELAY_MS);
  assert.match(view.limitPlan.clock, /^\d{2}:\d{2}$/);
  assert.equal(sessionDetails(cfg, "alice#1111222233334444", null).limitPlan, undefined);
  await cancelPlansFor(cfg, ADDRESS);
  assert.equal(sessionDetails(cfg, ADDRESS, null).limitPlan, undefined);
});

test("POST cancels the session's plan and answers with the card it removed", async (t) => {
  const { env, cfg, id } = await setup(t);
  const answer = await post(env, { project: cfg.project, target: ADDRESS });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { removed: [id] });
  assert.ok(readCard(cfg, id).plan.canceled[ADDRESS], "the card keeps the plan with the session marked canceled");
});

test("a busy card lock answers 409 and keeps the plan", async (t) => {
  const { env, cfg, id } = await setup(t);
  // Another holder owns the card's lock: the cancel cannot read the plan, so it refuses instead of guessing.
  mkdirSync(`${cardFile(cfg, id)}.lock`, { recursive: true });
  const answer = await post(env, { project: cfg.project, target: ADDRESS });
  assert.equal(answer.status, 409);
  assert.match((await answer.json()).error, /busy/i);
  assert.ok(readCard(cfg, id).plan, "the plan survives the refused cancel");
});

test("anything other than a same-origin POST with a session target is refused", async (t) => {
  const { env, cfg } = await setup(t);
  const wrongMethod = await limitPlanApi(new Request(`${BASE}/api/limit-plan`), env);
  assert.equal(wrongMethod.status, 405);
  const foreign = await post(env, { project: cfg.project, target: ADDRESS }, { Origin: "http://evil.example", "content-type": "application/json" });
  assert.equal(foreign.status, 403);
  const badTarget = await post(env, { project: cfg.project, target: "alice" });
  assert.equal(badTarget.status, 400);
});
