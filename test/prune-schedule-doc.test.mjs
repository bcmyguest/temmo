import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePruneArgs } from "../lib/prune.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const doc = readFileSync(path.join(ROOT, "docs", "builders.md"), "utf8");

function documentedPruneSchedule() {
  const block = /```json\n([\s\S]*?)```/g;
  for (const match of doc.matchAll(block)) {
    const entry = JSON.parse(match[1]);
    if (entry.name === "prune") return entry;
  }
  return null;
}

test("the documented hourly prune schedule entry runs a command prune accepts", () => {
  const entry = documentedPruneSchedule();
  assert.ok(entry, "docs/builders.md documents a prune schedule entry");
  assert.deepEqual(entry.command.slice(0, 2), ["temmo", "prune"]);
  const flags = parsePruneArgs(entry.command.slice(2));
  assert.ok(flags, "the documented flags pass parsePruneArgs");
  assert.equal(flags.apply, true);
  assert.equal(flags.json, true);
});

test("docs/builders.md says which worktrees the backlog rule covers and that the schedule is opt-in", () => {
  const section = /^### Worktree backlog$/m.exec(doc);
  assert.ok(section, "docs/builders.md has a Worktree backlog section");
  const next = doc.indexOf("\n#", section.index + 1);
  const body = doc.slice(section.index, next === -1 ? undefined : next);
  assert.match(body, /\.claude\/worktrees\/agent-/);
  assert.match(body, /dirty/);
  assert.match(body, /opt-in|operator adds/);
  assert.match(body, /temmo prune --apply/);
});
