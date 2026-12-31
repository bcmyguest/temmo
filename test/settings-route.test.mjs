import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSelection, selectionHash } from "../web/lib/selection.js";
import { SECTION_IDS, defaultSection, sectionValue, visibleSections } from "../web/lib/settings-sections.js";

// The Settings page's address: level=settings, and one section id per group.

test("settings has its own address, with and without a section", () => {
  assert.equal(selectionHash({ level: "settings" }), "level=settings");
  assert.equal(selectionHash({ level: "settings", section: "agents" }), "level=settings&section=agents");
  assert.deepEqual(parseSelection("level=settings&section=agents"), {
    project: "", level: "settings", harness: "", session: "", tab: "chat", run: "", section: "agents",
  });
  assert.equal(parseSelection("level=settings").section, "");
});

test("an unknown section names no group", () => {
  assert.equal(parseSelection("level=settings&section=nope").section, "");
});

test("every section id reads back", () => {
  for (const id of SECTION_IDS) assert.equal(parseSelection(`level=settings&section=${id}`).section, id);
});

test("Closed projects and Account show only when they have something to show", () => {
  const ids = visibleSections({ closed: 0, account: false }).map(([id]) => id);
  assert.equal(ids.includes("closed"), false);
  assert.equal(ids.includes("account"), false);
  const all = visibleSections({ closed: 2, account: true }).map(([id]) => id);
  assert.deepEqual(all.slice(-2), ["closed", "account"]);
});

test("rows show a value only from state already in the page", () => {
  assert.equal(sectionValue("notifications", { alerts: "questions" }), "Questions only");
  assert.equal(sectionValue("appearance", { theme: "dark" }), "Dark");
  assert.equal(sectionValue("closed", { closed: 3 }), "3");
  assert.equal(sectionValue("agents", { alerts: "all" }), "");
  assert.equal(defaultSection(visibleSections({ closed: 0, account: false })), "notifications");
});
