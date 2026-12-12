import test from "node:test";
import assert from "node:assert/strict";
import { buildManifest, prNumberOf } from "../lib/factory-bench/manifest.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const merged = (id, over = {}) => ({
  id,
  title: `task ${id}`,
  status: "done",
  detail: "criteria for " + id,
  progress: [{ at: 1, by: "x", text: "merged on origin/main as 88aec2728 (#236)" }],
  review: { commit: SHA_A, base: SHA_B, decision: { action: "accept", at: 2, by: "op" } },
  ...over,
});

test("prNumberOf reads the merge number from the latest progress line", () => {
  const task = { progress: [
    { at: 1, by: "x", text: "built (#100)" },
    { at: 2, by: "x", text: "merged as abc (#236)" },
  ] };
  assert.equal(prNumberOf(task), 236);
  assert.equal(prNumberOf({ progress: [] }), null);
});

test("manifest keeps only done tasks accepted with a base SHA and a PR", () => {
  const tasks = [
    merged("zeta"),
    merged("open-one", { status: "open" }),
    merged("returned", { review: { commit: SHA_A, base: SHA_B, decision: { action: "return", at: 2, by: "op", note: "x" } } }),
    merged("no-base", { review: { commit: SHA_A, decision: { action: "accept", at: 2, by: "op" } } }),
    merged("no-pr", { progress: [] }),
    merged("alpha"),
  ];
  const { entries, skipped } = buildManifest(tasks);
  assert.deepEqual(entries.map((e) => e.task), ["alpha", "zeta"]);
  assert.deepEqual(entries[0], { task: "alpha", title: "task alpha", pr: 236, base: SHA_B, criteria: "criteria for alpha" });
  assert.deepEqual(skipped, { "not done": 1, "not accepted": 1, "no base sha": 1, "no pr": 1 });
});

test("manifest is capped and reports how many more were eligible", () => {
  const tasks = ["c", "a", "b"].map((id) => merged(id));
  const { entries, eligible } = buildManifest(tasks, { max: 2 });
  assert.deepEqual(entries.map((e) => e.task), ["a", "b"]);
  assert.equal(eligible, 3);
});

test("manifest falls back to the brief's first paragraph when there is no detail", () => {
  const { entries } = buildManifest([merged("p", { detail: undefined, brief: "First line.\n\nSecond." })]);
  assert.equal(entries[0].criteria, "First line.");
});
