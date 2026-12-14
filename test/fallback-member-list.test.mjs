// A member's `fallback` is an ordered comma list: parsed and checked item by item, round-tripped, and tried in order before the team chain.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DotError, parseDot, serializeDot } from "../lib/catalog/dot.ts";
import { patternFromTeam, teamFromPattern, validatePattern, withExtras } from "../lib/catalog/pattern-model.ts";
import { fallbackList } from "../lib/harness.ts";
import { roleBrief, roleChain } from "../lib/pattern-runs.ts";

const OPUS = "claude:claude-opus-5-5";
const HAIKU = "claude:claude-haiku-5-5";
const SOL = "codex:gpt-6.2-sol";
const TEAM = `digraph "duo" {
  pm [agent="cursor:auto", prompt="Plan.", fallback="${SOL}, ${HAIKU}"];
  pm -> done [on="ok", required=true];
}`;

test("fallbackList splits a comma list, trims items and drops empty ones", () => {
  assert.deepEqual(fallbackList(`${SOL}, ${HAIKU},`), [SOL, HAIKU]);
  assert.deepEqual(fallbackList("codex"), ["codex"]);
  assert.deepEqual(fallbackList(undefined), []);
  assert.deepEqual(fallbackList(7), []);
});

test("a node fallback comma list parses, checks each item, and round-trips through the writer and the pattern shape", () => {
  const team = parseDot(TEAM);
  assert.equal(team.nodes[0].fallback, `${SOL},${HAIKU}`);
  const text = serializeDot(team);
  assert.match(text, /fallback="codex:gpt-6.2-sol,claude:claude-haiku-5-5"/);
  assert.equal(parseDot(text).nodes[0].fallback, `${SOL},${HAIKU}`);
  const pattern = withExtras(validatePattern(patternFromTeam(team)), team);
  assert.equal(pattern.roles[0].fallback, `${SOL},${HAIKU}`);
  assert.equal(parseDot(serializeDot(teamFromPattern(pattern))).nodes[0].fallback, `${SOL},${HAIKU}`);
  assert.throws(() => parseDot(TEAM.replace(HAIKU, "nope:x")), (error) => error instanceof DotError && error.line === 2 && /agent harness must be one of/.test(error.message));
  assert.throws(() => parseDot(TEAM.replace(`${SOL}, ${HAIKU}`, " , ")), (error) => error instanceof DotError && error.line === 2 && /fallback needs at least one/.test(error.message));
});

test("roleChain tries the member list in order, then the passed chain, skipping repeats, the role's own label and tried labels", () => {
  const role = { id: "pm", harness: "cursor", model: "auto", fallback: `${SOL},cursor:auto,${HAIKU},${SOL}` };
  assert.deepEqual(roleChain(role, { fallbacks: [OPUS, HAIKU, "cursor"] }).map((item) => item.label), [SOL, HAIKU, OPUS, "cursor"]);
  assert.deepEqual(roleChain(role, { fallbacks: [OPUS], tried: [SOL] }).map((item) => item.label), [HAIKU, OPUS]);
});

test("the role brief names the first model of a member fallback list", () => {
  const role = { id: "pm", harness: "cursor", model: "auto", responsibility: "Plan.", fallback: `${SOL},${HAIKU}` };
  const text = roleBrief({ id: "r1", definition: { name: "duo", roles: [role], handoffs: [] }, task: "t" }, role, undefined, undefined);
  assert.match(text, /This session continues as codex:gpt-6.2-sol\. /);
});
