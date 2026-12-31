import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSelection, selectionHash } from "../web/lib/selection.js";
import { SECTION_IDS, SETTINGS_SECTIONS, matches, searchItems, searchSections, visibleSections } from "../web/lib/settings-sections.js";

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
  const ids = visibleSections().map(([id]) => id);
  assert.equal(ids.includes("closed"), false);
  assert.equal(ids.includes("account"), false);
  const all = visibleSections({ closed: 2, signedIn: true });
  assert.deepEqual(all.map(([id]) => id).slice(-2), ["closed", "account"]);
  assert.deepEqual(Object.keys(all.at(-1)[2]), ["user", "server"]);
  assert.deepEqual(Object.keys(visibleSections({ app: true }).at(-1)[2]), ["server"], "no Sign out for nobody");
});

const found = (query, items) => searchSections(SETTINGS_SECTIONS, query, items);

test("a search finds a setting by its title, an option, a description or another word for it", () => {
  assert.deepEqual(found("dark"), { appearance: ["theme"] });
  assert.deepEqual(found("Log-out"), { account: ["user"] });
  assert.deepEqual(found("logout"), { account: ["user"] });
  assert.deepEqual(found("push").notifications, ["level", "device"]);
  assert.deepEqual(found("wait for the reset"), { agents: ["limit"] });
  assert.deepEqual(found("tailnet"), { previews: ["previews"] });
  assert.deepEqual(found("printer"), {});
});

test("a group's title brings all of it, and no words bring everything", () => {
  assert.deepEqual(found("agents and models").agents, ["fallbacks", "limit", "concurrency", "host"]);
  assert.deepEqual(Object.keys(found("  ")), SECTION_IDS);
});

test("every word must start a word", () => {
  assert.equal(matches("dev prev", "Dev server previews"), true);
  assert.equal(matches("server printer", "Dev server previews"), false);
  assert.equal(matches("view", "Dev server previews"), false);
});

test("closed projects and lessons match row by row, unless the group itself matches", () => {
  const closed = ["harbor-legacy", "tide-tables"];
  assert.deepEqual(found("harbor", { closed }), { closed: ["closed"] });
  assert.deepEqual(searchItems("closed", "harbor", closed), ["harbor-legacy"]);
  assert.deepEqual(searchItems("closed", "reopen", closed), closed);
  assert.deepEqual(found("harbor tide", { closed }), {}, "words from two rows are no match");
});
