// The since card's time formatter (web/lib/since-time.js) on its own: today reads hours and minutes, a moment not
// today names the day, and one more than six days back also shows the date. Fixed zone and locale, fixed clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sinceTime } from "../web/lib/since-time.js";

const OPTS = { locale: "en-US", timeZone: "UTC" };
const at = iso => Date.parse(iso);
// 2026-12-30 is a Wednesday; its week runs Mon Dec 28 .. Wed Dec 30.
const NOW = at("2026-12-30T16:05:00Z");

test("today reads hours and minutes only", () => {
  assert.equal(sinceTime(at("2026-12-30T14:01:00Z"), NOW, OPTS), "14:01");
  assert.equal(sinceTime(at("2026-12-30T00:00:30Z"), NOW, OPTS), "00:00");
});

test("a moment not today names the day", () => {
  assert.equal(sinceTime(at("2026-12-29T14:01:00Z"), NOW, OPTS), "Tue 14:01");
  assert.equal(sinceTime(at("2026-12-28T09:05:00Z"), NOW, OPTS), "Mon 09:05");
});

test("six days back still names only the day; seven also shows the date", () => {
  assert.equal(sinceTime(at("2026-12-24T14:01:00Z"), NOW, OPTS), "Thu 14:01");
  assert.equal(sinceTime(at("2026-12-23T14:01:00Z"), NOW, OPTS), "Wed, Dec 23 14:01");
  assert.equal(sinceTime(at("2026-12-01T08:30:00Z"), NOW, OPTS), "Tue, Dec 1 08:30");
});

test("the day boundary follows the zone, not the host's clock", () => {
  // 2026-12-29T20:00Z is already 2026-12-30 in Tokyo, so against a Tokyo morning it reads as today.
  const TOKYO = { locale: "en-US", timeZone: "Asia/Tokyo" };
  assert.equal(sinceTime(at("2026-12-29T20:00:00Z"), at("2026-12-30T01:00:00Z"), TOKYO), "05:00");
  // The same two moments read a day apart in UTC.
  assert.equal(sinceTime(at("2026-12-29T20:00:00Z"), at("2026-12-30T01:00:00Z"), OPTS), "Tue 20:00");
});
