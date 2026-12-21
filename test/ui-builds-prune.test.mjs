// web/.next-builds grows by one directory per build and nothing removed the old ones: 7.8 GB over 70 builds by
// 2026-12-20. The prune must never delete a build something can still be serving, so these pin what it protects.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildsInUse, currentBuild, humanBytes, listBuilds, pruneBuilds } from "../lib/ui-builds.ts";
import { tempDir } from "./helpers/tmp.mjs";

/** A builds directory holding `names` as published builds, newest first (so `names[0]` has the latest mtime). */
function buildsDir(t, names, current = names.at(-1)) {
  // A checkout root under the temp dir, so <root>/web/.next-builds matches the real layout and the fake proc tree
  // beside it does not land in /tmp itself.
  const root = path.join(tempDir(t, "temmo-builds-"), "checkout");
  const builds = path.join(root, "web", ".next-builds");
  mkdirSync(builds, { recursive: true });
  const base = Date.now() / 1000;
  names.forEach((name, index) => {
    const dir = path.join(builds, name);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "BUILD_ID"), name);
    writeFileSync(path.join(dir, "payload"), "x".repeat(64));
    // names[0] is newest, so it gets the latest mtime; each later entry is one minute older.
    const at = base - index * 60;
    utimesSync(dir, at, at);
  });
  writeFileSync(path.join(builds, "current"), current + "\n");
  return builds;
}

test("the newest builds and the current pointer survive a prune", (t) => {
  const names = ["build-d", "build-c", "build-b", "build-a"];
  const builds = buildsDir(t, names, "build-c");
  const result = pruneBuilds(builds, { keep: 2, inUse: () => new Set() });
  assert.deepEqual(result.removed.sort(), ["build-a", "build-b"]);
  assert.deepEqual(listBuilds(builds), ["build-d", "build-c"]);
});

test("a build a live process is serving is never removed, however old", (t) => {
  const builds = buildsDir(t, ["build-new", "build-mid", "build-old"], "build-new");
  const result = pruneBuilds(builds, { keep: 1, inUse: () => new Set(["build-old"]) });
  assert.deepEqual(result.removed, ["build-mid"], "the oldest survives because a server holds it");
  assert.equal(listBuilds(builds).includes("build-old"), true);
});

test("a server's own start time decides which build it serves", (t) => {
  // A server resolves `current` once at startup, so the build it serves is the newest that existed when it started.
  const builds = buildsDir(t, ["build-new", "build-old"], "build-new");
  // The checkout root the fake proc tree sits beside: buildsDir's root is the temp dir holding web/.
  const root = path.dirname(path.dirname(builds));
  const proc = path.join(root, "proc");
  const pid = path.join(proc, "1234");
  mkdirSync(pid, { recursive: true });
  writeFileSync(path.join(pid, "cmdline"), "next-server (v16.4.6)\0");
  // A cwd inside this checkout, without needing the whole path to exist as a directory.
  symlinkSync(root, path.join(pid, "cwd"));
  const newest = statSync(path.join(builds, "build-new")).mtimeMs;
  utimesSync(pid, newest / 1000 + 1, newest / 1000 + 1);
  assert.deepEqual([...buildsInUse(builds, { proc })], ["build-new"], "the build that existed when it started");

  // A server started before the newest build existed serves the one before it.
  utimesSync(pid, newest / 1000 - 60, newest / 1000 - 60);
  assert.deepEqual([...buildsInUse(builds, { proc })], ["build-old"], "the newest build is newer than the server");

  // A process that is not a Next server is not serving any build.
  writeFileSync(path.join(pid, "cmdline"), "bash\0");
  utimesSync(pid, newest / 1000 + 1, newest / 1000 + 1);
  assert.deepEqual([...buildsInUse(builds, { proc })], [], "only a Next server serves a build");

  // Nor is one running out of another checkout: its cwd is not inside this one.
  writeFileSync(path.join(pid, "cmdline"), "next-server (v16.4.6)\0");
  const elsewhere = path.join(path.dirname(root), "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  unlinkSync(path.join(pid, "cwd"));
  symlinkSync(elsewhere, path.join(pid, "cwd"));
  assert.deepEqual([...buildsInUse(builds, { proc })], [], "a server in another checkout serves another folder");
});

test("the current pointer is protected even when it is not among the newest", (t) => {
  const builds = buildsDir(t, ["build-new", "build-old"], "build-old");
  pruneBuilds(builds, { keep: 1, inUse: () => new Set() });
  assert.equal(currentBuild(builds), "build-old");
  assert.equal(listBuilds(builds).includes("build-old"), true, "current is what a server started now resolves");
});

test("a directory that is not a build, and one with no BUILD_ID, are left alone", (t) => {
  const builds = buildsDir(t, ["build-new", "build-old"], "build-new");
  mkdirSync(path.join(builds, "not-a-build"));
  const result = pruneBuilds(builds, { keep: 1, inUse: () => new Set() });
  assert.deepEqual(result.removed, ["build-old"], "only a real build directory is pruned");
  assert.equal(listBuilds(builds).includes("not-a-build"), false, "a stray directory is not counted as a build");
});

test("a prune reports what it reclaimed, and an empty folder is a no-op", (t) => {
  const builds = buildsDir(t, ["build-b", "build-a"], "build-b");
  const result = pruneBuilds(builds, { keep: 1, inUse: () => new Set() });
  assert.equal(result.removed.length, 1);
  assert.ok(result.bytes >= 64, "the removed build's bytes are counted");
  const empty = path.join(tempDir(t, "temmo-builds-empty-"), ".next-builds");
  assert.deepEqual(pruneBuilds(empty, { keep: 1 }), { removed: [], kept: [], bytes: 0 }, "a missing folder is not an error");
});

test("the log names each build it removed, so a deploy can be audited", (t) => {
  const builds = buildsDir(t, ["build-b", "build-a"], "build-b");
  const lines = [];
  pruneBuilds(builds, { keep: 1, inUse: () => new Set(), log: (line) => lines.push(line) });
  assert.deepEqual(lines, ["removed build-a"]);
});

test("humanBytes reads in units the operator thinks in", () => {
  assert.equal(humanBytes(0), "0 B");
  assert.equal(humanBytes(1023), "1023 B");
  assert.equal(humanBytes(1024), "1.0 KB");
  assert.equal(humanBytes(7.8 * 1024 ** 3), "7.8 GB");
  assert.equal(humanBytes(20 * 1024 ** 3), "20 GB");
});

test("currentBuild ignores a pointer that is not a build name", (t) => {
  const builds = buildsDir(t, ["build-a"]);
  writeFileSync(path.join(builds, "current"), "../../etc\n");
  assert.equal(currentBuild(builds), "", "a traversing pointer names nothing to keep");
  assert.equal(readFileSync(path.join(builds, "current"), "utf8").trim(), "../../etc");
});
