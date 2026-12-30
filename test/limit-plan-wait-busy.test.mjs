// The "Wait for reset" pick reports a busy card lock instead of claiming a wait that was not stored: planWait
// answers {busy} and chooseLimit turns it into a failed answer, the same words the skip and the replace pick use.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, cardFile, chooseLimit, readCard } from "../lib/limit-alert.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "aabbccddeeff0011";
const NOW = 1_800_000_000_000;
const RESETS = NOW + 7_200_000;
const KNOWN = { window: "five_hour", windowName: "5-hour", resetsAt: RESETS, verified: true, source: "test" };

// A card on a scratch home and state dir, on the fake bus, created through alertLimit itself.
async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-");
  const env = peerEnv(fake, { peer: "alice", HOME: home, XDG_CONFIG_HOME: startInFolder(home) });
  const cfg = loadConfig(env);
  const sent = await alertLimit({ ...cfg, session: SESSION }, { harness: "claude", limit: KNOWN, env, now: NOW, listed: async () => ({}), available: () => [], send: async () => {} });
  return { env, cfg, id: sent.id };
}

const pick = (s) => chooseLimit(s.cfg, { env: s.env, id: s.id, label: WAIT_LABEL, now: NOW, start: async () => { throw new Error("wait must not start anything"); } });

test("a busy card lock fails the wait pick and stores no plan", async (t) => {
  const s = await setup(t);
  // Another holder owns the card's lock: the pick cannot store the plan, so it must not answer "waiting".
  mkdirSync(`${cardFile(s.cfg, s.id)}.lock`, { recursive: true });
  assert.deepEqual(await pick(s), { status: "failed", detail: "The limit card is busy; try again" });
  assert.equal(readCard(s.cfg, s.id).plan, undefined);
});

test("an unlocked card stores the plan and answers waiting", async (t) => {
  const s = await setup(t);
  assert.deepEqual(await pick(s), { status: "waiting", detail: "Waiting for reset" });
  assert.equal(readCard(s.cfg, s.id).plan.dueAt, RESETS + 60_000);
});
