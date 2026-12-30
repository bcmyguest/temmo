// The composer's strip clock: when the open plan fires on another day it carries the weekday ("Fri 10:01"), a plan
// firing today keeps its bare clock. Rendered with react-dom/server after an swc transform, the way the other
// *-ui tests render web/app components.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const nodeRequire = createRequire(import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/limit-plan-notice.tsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)((id) => {
  if (id === "@/components/ui/button") return { Button: (props) => createElement("button", null, props.children) };
  if (id.endsWith("setting-switch")) return { ask: async () => ({ ok: true }) };
  return nodeRequire(id);
}, exports);
const { LimitPlanNotice, cancelledStill, planShown, stripClock } = exports;

// A fixed "today" every clock comparison reads against: local Wed 30 Dec 2026, 9:00. The tests used to compare
// against the real clock, so the weekday test broke on 15 January 2027, when FAR became "today".
const NOW = new Date(2026, 11, 30, 9, 0, 0).getTime();
// Local 2027-01-15 10:01 is a Friday, a day after NOW.
const FAR = new Date(2027, 0, 15, 10, 1, 0).getTime();

const render = (limitPlan, now = NOW) => renderToStaticMarkup(createElement(LimitPlanNotice, { agent: { id: "alice#aabbccddeeff0011", limitPlan }, project: "p", now }));

test("the strip carries the weekday when the plan fires on another day", () => {
  assert.equal(stripClock({ at: FAR, clock: "10:01" }, NOW), "Fri 10:01");
  const markup = render({ at: FAR, clock: "10:01" });
  assert.ok(markup.includes("Continues at Fri 10:01."), markup);
});

test("the strip stays bare when the plan fires today", () => {
  const today = new Date(NOW);
  today.setHours(12, 0, 0, 0);
  assert.equal(stripClock({ at: today.getTime(), clock: "12:00" }, NOW), "12:00");
  const markup = render({ at: today.getTime(), clock: "12:00" });
  assert.ok(markup.includes("Continues at 12:00."), markup);
  assert.ok(!/Continues at \w{3} 12:00/.test(markup), markup);
});

test("the notice renders nothing without a plan", () => {
  assert.equal(render(undefined), "");
});

// Cancelling is a click no static render can make, so the notice's show-rule is exported and tested as a rule:
// the cancelled plan's own `at` hides it, and any later plan shows again.
test("a cancelled plan stays hidden and a later plan shows", () => {
  assert.equal(planShown({ at: 200 }, 0), true, "an open plan shows");
  assert.equal(planShown({ at: 200 }, 200), false, "the cancelled plan stays hidden");
  assert.equal(planShown({ at: 200 }, 300), false, "an earlier plan stays hidden");
  assert.equal(planShown({ at: 300 }, 200), true, "a later plan shows again");
  assert.equal(planShown(undefined, 0), false);
  assert.equal(planShown(null, 0), false);
});

test("waiting again for the same reset after a cancel shows the strip again", () => {
  const plan = { at: FAR, clock: "10:01" };
  const cancelled = cancelledStill(plan, FAR);
  assert.equal(planShown(plan, cancelled), false, "the cancelled plan stays hidden while the server still lists it");
  assert.equal(planShown(plan, cancelledStill(undefined, cancelled)), true, "once it is gone, the same time shows again");
});
