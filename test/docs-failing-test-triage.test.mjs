// The failing-test triage rule is a checked-in doc rule: development.md holds it and AGENTS.md points to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("development.md holds one failing-test triage when/then rule naming the base-commit worktree", async () => {
  const dev = await readFile(`${root}docs/development.md`, "utf8");
  const start = dev.indexOf("### Classify failing tests");
  assert.notEqual(start, -1, "missing ### Classify failing tests section");
  const body = dev.indexOf("\n", start) + 1;
  const next = dev.slice(body).search(/^#{1,3} /m);
  const section = dev.slice(start, next === -1 ? undefined : body + next);
  const rules = section.split("\n").filter((line) => line.startsWith("- **When**"));
  assert.equal(rules.length, 1, "expected exactly one when/then rule");
  const rule = rules[0];
  assert.match(rule, /\*\*then\*\*/);
  assert.match(rule, /git worktree add --detach/);
  assert.match(rule, /node_modules/);
  assert.match(rule, /failing test files/);
  assert.match(rule, /Remove the worktree/);
  assert.match(rule, /Fix only the failures that are yours/);
});

test("AGENTS.md points to the failing-test triage section", async () => {
  const agents = await readFile(`${root}AGENTS.md`, "utf8");
  assert.match(agents, /\(docs\/development\.md#classify-failing-tests\)/);
});
