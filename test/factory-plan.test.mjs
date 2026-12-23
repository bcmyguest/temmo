// The factory window and daily ceiling in a named timezone: windows past midnight, daylight-saving changes, bad plans.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dayOf, parseFactoryPlan, readFactoryPlan, windowAt, writeFactoryPlan } from "../lib/factory-plan.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NY = "America/New_York";
const EVERY = [0, 1, 2, 3, 4, 5, 6];
const at = (iso) => Date.parse(iso);
const iso = (ms) => ms === null ? null : new Date(ms).toISOString().slice(0, 16) + "Z";
const seen = (window, zone, now) => { const { open, until } = windowAt(window, zone, at(now)); return [open, iso(until)]; };

test("a weekday window opens and closes on the plan's clock, not the host's", () => {
  const work = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };
  // 2026-12-22 is a Tuesday; New York is UTC-5.
  assert.deepEqual(seen(work, NY, "2026-12-22T13:59:59Z"), [false, "2026-12-22T14:00Z"]);
  assert.deepEqual(seen(work, NY, "2026-12-22T14:00:00Z"), [true, "2026-12-22T23:00Z"]);
  assert.deepEqual(seen(work, NY, "2026-12-22T23:00:00Z"), [false, "2026-12-23T14:00Z"]);
  assert.deepEqual(seen(work, NY, "2026-12-26T15:00:00Z"), [false, "2026-12-28T14:00Z"], "Saturday waits for Monday");
  assert.deepEqual(seen(work, "Asia/Tokyo", "2026-12-22T00:30:00Z"), [true, "2026-12-22T09:00Z"]);
});

test("a window past midnight belongs to the day it opens on", () => {
  const friday = { days: [5], start: "22:00", end: "06:00" };
  assert.deepEqual(seen(friday, NY, "2026-12-26T04:00:00Z"), [true, "2026-12-26T11:00Z"], "Friday 23:00");
  assert.deepEqual(seen(friday, NY, "2026-12-26T10:59:00Z"), [true, "2026-12-26T11:00Z"], "Saturday 05:59");
  assert.deepEqual(seen(friday, NY, "2026-12-25T10:00:00Z"), [false, "2026-12-26T03:00Z"], "Friday 05:00 belongs to Thursday");
});

test("equal start and end run a full day, and every day never closes", () => {
  assert.deepEqual(seen({ days: [2], start: "09:00", end: "09:00" }, NY, "2026-12-23T13:00:00Z"), [true, "2026-12-23T14:00Z"]);
  assert.deepEqual(seen({ days: EVERY, start: "00:00", end: "00:00" }, NY, "2026-12-23T13:00:00Z"), [true, null]);
});

test("the spring change moves a skipped time forward, and keeps the closing wall clock", () => {
  // New York skips 02:00-03:00 on 2026-03-08.
  assert.deepEqual(seen({ days: EVERY, start: "22:00", end: "06:00" }, NY, "2026-03-08T04:00:00Z"), [true, "2026-03-08T10:00Z"], "06:00 is UTC-4");
  assert.deepEqual(seen({ days: [0], start: "02:30", end: "05:00" }, NY, "2026-03-08T06:59:00Z"), [false, "2026-03-08T07:00Z"], "02:30 opens as the clock jumps to 03:00");
  // London skips 01:00-02:00 on 2027-03-28.
  const night = { days: EVERY, start: "01:30", end: "02:30" };
  assert.deepEqual(seen(night, "Europe/London", "2027-03-28T01:00:00Z"), [true, "2027-03-28T01:30Z"], "the half hour that exists still opens");
  assert.deepEqual(seen({ days: EVERY, start: "23:30", end: "00:30" }, "Asia/Beirut", "2027-03-27T21:45:00Z"), [true, "2027-03-27T22:00Z"], "a skipped end closes at the jump");
  assert.deepEqual(seen({ days: [0], start: "02:00", end: "03:00" }, NY, "2026-03-08T07:00:00Z"), [false, "2026-03-15T06:00Z"], "a window inside the skipped hour does not open that day");
});

test("the autumn change runs one unbroken window over the repeated hour", () => {
  // New York repeats 01:00-02:00 on 2026-11-01.
  const across = { days: [0], start: "01:30", end: "05:00" };
  assert.deepEqual(seen(across, NY, "2026-11-01T05:30:00Z"), [true, "2026-11-01T10:00Z"], "opens on the first 01:30");
  assert.equal(windowAt(across, NY, at("2026-11-01T06:15:00Z")).open, true, "stays open at the second 01:15");
  assert.deepEqual(seen({ days: [0], start: "00:00", end: "01:30" }, NY, "2026-11-01T06:15:00Z"), [true, "2026-11-01T06:30Z"], "closes on the last 01:30");
});

test("the counted day follows the plan's midnight, 23 or 25 hours long at a change", () => {
  const hours = (now) => { const { start, end } = dayOf(at(now), NY); return (end - start) / 3_600_000; };
  assert.equal(iso(dayOf(at("2026-12-22T03:00:00Z"), NY).start), "2026-12-21T05:00Z");
  assert.deepEqual([hours("2026-03-08T12:00:00Z"), hours("2026-11-01T12:00:00Z"), hours("2026-12-22T12:00:00Z")], [23, 25, 24]);
});

test("a plan round-trips, a bad one is refused by field, and a broken file is an error, never no limit", (t) => {
  const cfg = { stateDir: tempDir(t, "temmo-factory-plan-"), project: "demo" };
  assert.equal(readFactoryPlan(cfg), null);
  const plan = { timeZone: NY, window: { days: [5, 1, 1], start: "22:00", end: "06:00" }, runsPerDay: 3 };
  writeFactoryPlan(cfg, plan);
  assert.deepEqual(readFactoryPlan(cfg), { ...plan, window: { ...plan.window, days: [1, 5] } });
  assert.throws(() => parseFactoryPlan({ ...plan, timeZone: "Mars/Olympus" }), /timeZone/);
  assert.throws(() => parseFactoryPlan({ ...plan, runsPerDay: 0 }), /runsPerDay/);
  assert.throws(() => parseFactoryPlan({ ...plan, window: { days: [], start: "22:00", end: "06:00" } }), /window\.days/);
  assert.throws(() => parseFactoryPlan({ ...plan, window: { days: [1], start: "24:00", end: "06:00" } }), /HH:MM/);
  writeFileSync(join(cfg.stateDir, "demo", "factory-plan.json"), "{");
  assert.throws(() => readFactoryPlan(cfg), /factory-plan\.json/);
});
