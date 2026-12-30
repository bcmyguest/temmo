import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, chooseLimit, readCard } from "../lib/limit-alert.ts";
import { CONTINUE_MESSAGE, runLimitPlans } from "../lib/limit-plan-tick.ts";
import { planView } from "../lib/limit-plan.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const SESSION = "aabbccddeeff0011";
const ADDRESS = `alice#${SESSION}`;
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };
const PICK = 1_800_000_000_000;
const FIRST_RESET = PICK + 7_200_000;
const SECOND_RESET = PICK + 10_800_000;

// One session, two limit windows: each report opens its own card, and both cards list the session.
async function twoCards(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", PATH: tempDir(t, "no-bin-"), XDG_CONFIG_HOME: startInFolder(tempDir(t, "temmo-start-place-")) });
  const cfg = loadConfig(env);
  const report = (window, windowName, resetsAt) => alertLimit({ ...cfg, session: SESSION }, { harness: "claude", limit: { window, windowName, resetsAt, verified: true, source: "test" }, listed: async () => LISTED, available: () => ["codex"], send: async () => {}, now: PICK });
  const first = await report("five_hour", "5-hour", FIRST_RESET);
  const second = await report("weekly", "Weekly", SECOND_RESET);
  return { env, cfg, first: first.id, second: second.id };
}

const wait = (cfg, env, id, now) => chooseLimit(cfg, { env, id, label: WAIT_LABEL, start: async () => { throw new Error("wait must not start anything"); }, now });

test("storing a plan on one card cancels the session's older open plan on the other", async (t) => {
  const { env, cfg, first, second } = await twoCards(t);
  await wait(cfg, env, first, PICK);
  await wait(cfg, env, second, PICK + 1000);
  assert.ok(readCard(cfg, first).plan.canceled?.[ADDRESS], "the first card's plan is canceled for the session");
  assert.equal(readCard(cfg, second).plan.canceled?.[ADDRESS], undefined, "the newest card keeps its plan");
  assert.equal(planView(cfg, ADDRESS)?.at, SECOND_RESET + 60_000, "the open plan the session sees is the newest one");
});

test("the session continues once, from the newest plan", async (t) => {
  const { env, cfg, first, second } = await twoCards(t);
  await wait(cfg, env, first, PICK);
  await wait(cfg, env, second, PICK + 1000);
  const sends = [];
  const deps = { send: async (_cfg, target, body) => { sends.push([target, body]); }, sessions: () => [{ id: ADDRESS }] };
  const result = await runLimitPlans({ env, projects: [cfg], now: SECOND_RESET + 60_000, deps });
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]], "the canceled card sends nothing, the newest card sends once");
  assert.deepEqual(result.sent, [ADDRESS]);
});
