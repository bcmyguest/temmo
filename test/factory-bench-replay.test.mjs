import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir } from "./helpers/tmp.mjs";
import { replayEntry } from "../lib/factory-bench/replay.ts";
import { readTurnUsage } from "../lib/turn-usage.ts";

const entry = { task: "alpha", title: "t", pr: 236, base: "b".repeat(40), criteria: "c" };

test("dry-run replay requires a pinned factory-config commit", async (t) => {
  const dir = tempDir(t, "fbr");
  await assert.rejects(
    replayEntry(entry, { dryRun: true, arm: "base", rep: 0, runId: "bench1", configCommit: "", usageFile: join(dir, "u.jsonl") }),
    /factory-config commit/,
  );
});

test("dry-run replay is deterministic and writes usage records stamped with its run", async (t) => {
  const dir = tempDir(t, "fbr");
  const usageFile = join(dir, "turn-usage.jsonl");
  const opts = { dryRun: true, arm: "base", rep: 1, runId: "bench1", configCommit: "c".repeat(40), usageFile };
  const a = await replayEntry(entry, opts);
  const b = await replayEntry(entry, { ...opts, usageFile: join(dir, "other.jsonl") });
  assert.deepEqual(a, b);
  assert.equal(a.task, "alpha");
  assert.equal(a.base, entry.base);
  assert.equal(a.configCommit, "c".repeat(40));
  assert.equal(typeof a.merged, "boolean");
  const records = readTurnUsage(usageFile);
  assert.ok(records.length >= 1);
  assert.ok(records.every((r) => r.run === "bench1" && r.node === "alpha"));
});

test("a live replay is refused until the OpenShell harness is wired", async (t) => {
  const dir = tempDir(t, "fbr");
  await assert.rejects(
    replayEntry(entry, { dryRun: false, arm: "base", rep: 0, runId: "bench1", configCommit: "c".repeat(40), usageFile: join(dir, "u.jsonl") }),
    /dry-run only/,
  );
});
