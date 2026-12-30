import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, chooseLimit, readCard } from "../lib/limit-alert.ts";
import { PLAN_DELAY_MS, cancelPlansFor, planView, waitDescription } from "../lib/limit-plan.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const SESSION = "aabbccddeeff0011";
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };
const RESETS = 1_800_000_000_000 + 7_200_000;
const PICK = 1_800_000_000_000;

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", XDG_CONFIG_HOME: startInFolder(tempDir(t, "temmo-start-place-")) });
  const cfg = loadConfig(env);
  return { env, cfg, sessionCfg: { ...cfg, session: SESSION } };
}

// One card for the session, its published message captured, and nothing started no matter what.
const alert = (sessionCfg, limit, seen) => alertLimit(sessionCfg, { harness: "claude", limit, listed: async () => LISTED, available: () => ["codex"], send: async (_cfg, _topic, body) => { seen.push(body); } });
const wait = (cfg, env, id, now = PICK) => chooseLimit(cfg, { env, id, label: WAIT_LABEL, start: async () => { throw new Error("wait must not start anything"); }, now });
const clockOf = (at) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const KNOWN = { window: "five_hour", windowName: "5-hour", resetsAt: RESETS, verified: true, source: "test" };
const UNKNOWN = { ...KNOWN, resetsAt: null };
test("Wait for reset with a known reset time stores a plan on the card", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  const sent = await alert(sessionCfg, KNOWN, []);
  assert.deepEqual(await wait(cfg, env, sent.id), { status: "waiting", detail: "Waiting for reset" });
  assert.deepEqual(readCard(cfg, sent.id).plan, { dueAt: RESETS + PLAN_DELAY_MS, chosenAt: PICK });
});

test("a card with an unknown reset time stores no plan", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  const sent = await alert(sessionCfg, UNKNOWN, []);
  assert.deepEqual(await wait(cfg, env, sent.id), { status: "waiting", detail: "Waiting for reset" });
  assert.equal(readCard(cfg, sent.id).plan, undefined);
});

test("the card says the session continues by itself at the reset", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  const seen = [];
  await alert(sessionCfg, KNOWN, seen);
  const text = seen.join("\n");
  assert.ok(text.includes(WAIT_LABEL), "the wait option is still offered");
  assert.ok(text.includes(`Continues by itself at ${clockOf(RESETS + PLAN_DELAY_MS)}`), "the option says when it continues");
  assert.equal(waitDescription({ resetsAt: null }), "You continue it yourself");
});

test("planView shows the open plan for the session and cancel removes it", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  const sent = await alert(sessionCfg, KNOWN, []);
  await wait(cfg, env, sent.id);
  const address = `alice#${SESSION}`;
  const view = planView(cfg, address);
  assert.equal(view?.at, RESETS + PLAN_DELAY_MS);
  assert.equal(view?.clock, clockOf(RESETS + PLAN_DELAY_MS));
  assert.deepEqual(await cancelPlansFor(cfg, SESSION), [sent.id]);
  assert.equal(readCard(cfg, sent.id).plan, undefined);
  assert.equal(planView(cfg, address), null);
  assert.deepEqual(await cancelPlansFor(cfg, SESSION), []);
});
