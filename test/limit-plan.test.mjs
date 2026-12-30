import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, chooseLimit, readCard, skipLimit } from "../lib/limit-alert.ts";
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

// One card for the session, its published message captured, and nothing started no matter what. `now` fixes the
// card's own time, which the wait option's weekday is read against.
const alert = (sessionCfg, limit, seen, now) => alertLimit(sessionCfg, { harness: "claude", limit, listed: async () => LISTED, available: () => ["codex"], send: async (_cfg, _topic, body) => { seen.push(body); }, ...(now === undefined ? {} : { now }) });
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
  // The card's own time an hour before the reset: the same day, so the option keeps the bare clock. A reset on
  // another day carries its weekday, pinned in test/limit-card-wait-day.test.mjs.
  await alert(sessionCfg, KNOWN, seen, RESETS - 3_600_000);
  const text = seen.join("\n");
  assert.ok(text.includes(WAIT_LABEL), "the wait option is still offered");
  assert.ok(text.includes(`Continues by itself at ${clockOf(RESETS + PLAN_DELAY_MS)}`), "the option says when it continues");
  assert.equal(waitDescription({ resetsAt: null }), "You continue it yourself");
});

test("planView shows the open plan for the session and cancel marks it canceled", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  const sent = await alert(sessionCfg, KNOWN, []);
  await wait(cfg, env, sent.id);
  const address = `alice#${SESSION}`;
  const view = planView(cfg, address);
  assert.equal(view?.at, RESETS + PLAN_DELAY_MS);
  assert.equal(view?.clock, clockOf(RESETS + PLAN_DELAY_MS));
  assert.deepEqual(await cancelPlansFor(cfg, address), { removed: [sent.id], busy: false });
  assert.ok(readCard(cfg, sent.id).plan.canceled[address], "the card keeps the plan with the session marked canceled");
  assert.equal(planView(cfg, address), null);
  // Cancel again for the same session: nothing left to cancel, no error.
  assert.deepEqual(await cancelPlansFor(cfg, address), { removed: [], busy: false });
});

test("canceling one session leaves the card's other sessions planned", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  await alert(sessionCfg, KNOWN, []);
  // A second session reports the same window while the first card is open: its card joins and lists both sessions.
  const other = "1122334455667788";
  const joined = await alertLimit({ ...cfg, session: other }, { harness: "claude", limit: KNOWN, listed: async () => LISTED, available: () => ["codex"], send: async () => {} });
  assert.equal(joined.status, "sent");
  assert.equal(readCard(cfg, joined.id).sessions.length, 2);
  await wait(cfg, env, joined.id);
  assert.ok(planView(cfg, `alice#${SESSION}`));
  assert.ok(planView(cfg, `alice#${other}`));

  const { removed, busy } = await cancelPlansFor(cfg, `alice#${SESSION}`);
  assert.equal(busy, false);
  assert.deepEqual(removed, [joined.id]);
  assert.equal(planView(cfg, `alice#${SESSION}`), null, "the canceled session loses its view");
  assert.ok(planView(cfg, `alice#${other}`), "the other session keeps its plan");
});

test("a card the operator skips loses its plan", async (t) => {
  const { env, cfg, sessionCfg } = await setup(t);
  const sent = await alert(sessionCfg, KNOWN, []);
  await wait(cfg, env, sent.id);
  assert.ok(readCard(cfg, sent.id).plan);
  assert.deepEqual(await skipLimit(sessionCfg, sent.id), { status: "skipped" });
  assert.equal(readCard(cfg, sent.id).plan, undefined);
  assert.equal(readCard(cfg, sent.id).skipped, true);
});
