import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { BUILT_IN_PATTERNS } from "../lib/catalog/patterns.ts";
import { validatePattern } from "../lib/catalog/pattern-model.ts";

const templates = new URL("../lib/team-templates/", import.meta.url);

test("review-swarm fans out to three reviewers that use the review skill and joins them", () => {
  const swarm = BUILT_IN_PATTERNS["review-swarm"];
  assert.doesNotThrow(() => validatePattern(swarm));
  const checker = swarm.roles.find((role) => role.id === "checker");
  assert.equal(checker.count, 3);
  assert.equal(checker.skill, "review");
  assert.match(readFileSync(new URL("../skills/review/SKILL.md", import.meta.url), "utf8"), /^---\nname: review\n/);
  assert.equal(swarm.handoffs.find((handoff) => handoff.on === "reviewed").kind, "fan-in");
  assert.equal(swarm.handoffs.find((handoff) => handoff.on === "fix").cap, 3);
});

test("review-swarm is opt-in: no role can approve a merge and no other template calls it", () => {
  assert.ok(!BUILT_IN_PATTERNS["review-swarm"].roles.some((role) => role.id === "reviewer"));
  for (const name of readdirSync(templates)) {
    if (name === "review-swarm") continue;
    assert.doesNotMatch(readFileSync(new URL(`${name}/team.dot`, templates), "utf8"), /review-swarm/);
  }
});
