import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

const CLI = fileURLToPath(new URL("../tools/factory-bench.mjs", import.meta.url));
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

test("manifest CLI prints the manifest of a store file as JSON", (t) => {
  const dir = tempDir(t, "fbcli");
  const store = join(dir, "tasks.json");
  writeFileSync(store, JSON.stringify({ v: 1, tasks: [{
    id: "alpha", title: "Alpha", status: "done", detail: "criteria",
    progress: [{ at: 1, by: "x", text: "merged as abc (#7)" }],
    review: { commit: SHA_A, base: SHA_B, decision: { action: "accept", at: 2, by: "op" } },
  }] }));
  const run = spawnSync(process.execPath, [CLI, "manifest", store, "--max", "5"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.deepEqual(out.entries, [{ task: "alpha", title: "Alpha", pr: 7, base: SHA_B, criteria: "criteria" }]);
  assert.equal(out.eligible, 1);
});

test("manifest CLI with no command prints usage and exits 2", () => {
  const run = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /usage: factory-bench manifest/);
});
