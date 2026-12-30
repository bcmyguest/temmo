// The limit card's "Wait for reset" option shows the reset's day when the reset falls on another day than the
// card was published, and the bare clock when it falls the same day: cardMessage passes the card's own time to
// waitDescription (lib/limit-alert.ts). The card is published through the real alertLimit and the option is read
// back from the published message.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit } from "../lib/limit-alert.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "aabbccddeeff0011";
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };

// One card published through alertLimit at `now` with the given reset; the published messages as text.
async function publish(t, now, resetsAt) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-");
  const env = peerEnv(fake, { peer: "alice", HOME: home, PATH: tempDir(t, "no-bin-"), XDG_CONFIG_HOME: startInFolder(home) });
  const cfg = loadConfig(env);
  const posts = [];
  const result = await alertLimit({ ...cfg, session: SESSION }, {
    harness: "claude", limit: { window: "five_hour", windowName: "5-hour", resetsAt, verified: true, source: "test" },
    env, send: async (...args) => { posts.push(args); }, now, listed: async () => LISTED, available: () => [],
    start: async () => { throw new Error("a published card starts nothing"); },
  });
  assert.equal(result.status, "sent");
  assert.equal(posts.length, 1, "the card published exactly one line");
  return String(posts[0][2]);
}

// Thu 24 Dec 2026, 10:00 local time, so the clock and the weekday hold in every time zone.
const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime();

test("the wait option carries the weekday when the reset falls on another day", async (t) => {
  const message = await publish(t, NOW, new Date(2026, 11, 25, 14, 1, 0).getTime()); // Fri 14:01, due one minute later
  assert.ok(message.includes(WAIT_LABEL), "the option is the wait pick");
  assert.match(message, /Continues by itself at Fri 14:02/, "the weekday names the day the reset falls on");
});

test("the wait option keeps the bare clock when the reset falls the same day", async (t) => {
  const message = await publish(t, NOW, new Date(2026, 11, 24, 14, 1, 0).getTime()); // today, 14:01
  assert.match(message, /Continues by itself at 14:02/);
  assert.doesNotMatch(message, /at (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d/, "no weekday for a reset today");
});
