import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./helpers/tmp.mjs";
import { replayEntry } from "../lib/factory-bench/replay.ts";
import { readTurnUsage } from "../lib/turn-usage.ts";

function git(cwd, ...args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

/** A temp repo with a base commit and a later config commit. */
function fixture(t) {
  const repo = tempDir(t, "fbrepo");
  git(repo, "init", "-q");
  writeFileSync(join(repo, "f.txt"), "base\n");
  git(repo, "add", "f.txt");
  git(repo, "commit", "-q", "-m", "base");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "f.txt"), "config\n");
  git(repo, "commit", "-q", "-am", "config");
  const config = git(repo, "rev-parse", "HEAD");
  return { repo, base, config };
}

const entryFor = (task, base) => ({ task, title: "t", pr: 236, base, criteria: "c" });

test("dry-run replay requires a pinned factory-config commit", async (t) => {
  const { repo, base } = fixture(t);
  await assert.rejects(
    replayEntry(entryFor("alpha", base), { dryRun: true, arm: "base", rep: 0, runId: "bench1", configCommit: "", usageFile: join(tempDir(t, "fbu"), "u.jsonl"), repo }),
    /factory-config commit/,
  );
});

test("an unknown factory-config commit is refused", async (t) => {
  const { repo, base } = fixture(t);
  await assert.rejects(
    replayEntry(entryFor("alpha", base), { dryRun: true, arm: "base", rep: 0, runId: "bench1", configCommit: "f".repeat(40), usageFile: join(tempDir(t, "fbu"), "u.jsonl"), repo }),
    /unknown factory-config commit/,
  );
});

test("an unknown base SHA is refused", async (t) => {
  const { repo, config } = fixture(t);
  await assert.rejects(
    replayEntry(entryFor("alpha", "e".repeat(40)), { dryRun: true, arm: "base", rep: 0, runId: "bench1", configCommit: config, usageFile: join(tempDir(t, "fbu"), "u.jsonl"), repo }),
    /unknown base SHA/,
  );
});

test("the harness runs in a workspace at the base SHA, and the workspace is removed after", async (t) => {
  const { repo, base, config } = fixture(t);
  const seen = {};
  const harness = async ({ workspace }) => {
    seen.head = git(workspace, "rev-parse", "HEAD");
    seen.file = readFileSync(join(workspace, "f.txt"), "utf8");
    return { merged: true, reviewRounds: 1, escalations: 0, records: [] };
  };
  await replayEntry(entryFor("alpha", base), { dryRun: false, harness, arm: "base", rep: 0, runId: "bench1", configCommit: config, usageFile: join(tempDir(t, "fbu"), "u.jsonl"), repo });
  assert.equal(seen.head, base);
  assert.equal(seen.file, "base\n");
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1);
});

test("dry-run replay is deterministic and writes usage records stamped with its run and task", async (t) => {
  const { repo, base, config } = fixture(t);
  const usageFile = join(tempDir(t, "fbu"), "turn-usage.jsonl");
  const opts = { dryRun: true, arm: "base", rep: 1, runId: "bench1", configCommit: config, usageFile, repo };
  const a = await replayEntry(entryFor("alpha", base), opts);
  const b = await replayEntry(entryFor("alpha", base), { ...opts, usageFile: join(tempDir(t, "fbu"), "other.jsonl") });
  assert.deepEqual(a, b);
  assert.equal(a.task, "alpha");
  assert.equal(a.base, base);
  assert.equal(a.configCommit, config);
  assert.equal(typeof a.merged, "boolean");
  const records = readTurnUsage(usageFile);
  assert.ok(records.length >= 1);
  assert.ok(records.every((r) => r.run === a.run && r.node === "alpha"));
});

test("two tasks replayed into one usage file get distinct runs", async (t) => {
  const { repo, base, config } = fixture(t);
  const usageFile = join(tempDir(t, "fbu"), "turn-usage.jsonl");
  const opts = { dryRun: true, arm: "base", rep: 0, runId: "bench1", configCommit: config, usageFile, repo };
  const a = await replayEntry(entryFor("alpha", base), opts);
  const b = await replayEntry(entryFor("beta", base), opts);
  assert.notEqual(a.run, b.run);
  const records = readTurnUsage(usageFile);
  assert.equal(records.filter((r) => r.run === a.run).length, records.filter((r) => r.node === "alpha").length);
  assert.ok(records.filter((r) => r.node === "beta").every((r) => r.run === b.run));
});

test("a live replay needs a harness", async (t) => {
  const { repo, base, config } = fixture(t);
  await assert.rejects(
    replayEntry(entryFor("alpha", base), { dryRun: false, arm: "base", rep: 0, runId: "bench1", configCommit: config, usageFile: join(tempDir(t, "fbu"), "u.jsonl"), repo }),
    /needs a harness/,
  );
});
