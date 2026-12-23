// One moment has one age, whichever page prints it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ageOf, ago } from "../web/lib/age.js";
import { elapsed } from "../web/lib/thread-groups.ts";

const now = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test("chat, task and thread ages of one moment agree, and round down", () => {
  for (const [ms, age] of [[59_900, "59s"], [119_000, "1m"], [90 * MINUTE, "1h"], [24 * HOUR - 1, "23h"], [36 * HOUR, "1d"]]) {
    assert.equal(ageOf(now - ms, now), age);
    assert.equal(ago(now - ms, now), age + " ago");
    assert.equal(elapsed(ms), age);
  }
});

test("a chat age says never without a time, and just now under 15 seconds or ahead of the clock", () => {
  assert.equal(ago(0, now), "never");
  assert.equal(ago(undefined, now), "never");
  assert.equal(ago(now - 14_999, now), "just now");
  assert.equal(ago(now + 5000, now), "just now");
  assert.equal(ago(now - 15_000, now), "15s ago");
});
