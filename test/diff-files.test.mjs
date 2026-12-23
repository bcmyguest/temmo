// lib/diff-files.ts against real git output: names git quotes or tabs, binary, renamed, empty and mode-only files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseDiff } from "../lib/diff-files.ts";
import { diffFiles } from "../lib/pr-flow.ts";
import { tempDir } from "./helpers/tmp.mjs";

function repo(t, before, change) {
  const root = tempDir(t, "temmo-diff-files-");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  const write = (name, body) => { mkdirSync(join(root, name, ".."), { recursive: true }); writeFileSync(join(root, name), body); };
  git("init", "-q", "-b", "main");
  for (const [name, body] of Object.entries(before)) write(name, body);
  git("add", "-A");
  git("commit", "-qm", "base", "--allow-empty");
  change({ root, write });
  git("add", "-A");
  return git("diff", "--cached", "HEAD");
}

const shape = file => [file.path, file.kind, file.added, file.removed, file.binary];

test("each file keeps its name, kind, line counts and own patch", (t) => {
  const text = repo(t, { "a.ts": "one\ntwo\n", "gone.ts": "x\n", "old name.ts": "1\n2\n3\n4\n5\n" }, ({ root, write }) => {
    write("a.ts", "one\nTWO\nthree\n");
    write("new.ts", "n\n");
    rmSync(join(root, "gone.ts"));
    renameSync(join(root, "old name.ts"), join(root, "new name.ts"));
  });
  const files = parseDiff(text);
  assert.deepEqual(files.map(shape), [
    ["a.ts", "update", 2, 1, false], ["gone.ts", "delete", 0, 1, false], ["new name.ts", "rename", 0, 0, false], ["new.ts", "add", 1, 0, false],
  ]);
  assert.equal(files[2].from, "old name.ts");
  assert.equal(files.map(file => file.patch).join(""), text);
});

test("changed lines that look like headers count as lines", (t) => {
  const text = repo(t, { "q.sql": "-- old\nkeep\n" }, ({ write }) => write("q.sql", "++ new\nkeep\ndiff --git a/x b/x\n"));
  assert.deepEqual(parseDiff(text).map(shape), [["q.sql", "update", 2, 1, false]]);
});

test("names with spaces, non-ASCII letters and an inner ' b/' read back whole", (t) => {
  const names = ["a b/c.txt", "café \"x\".txt", "with space.txt"];
  const text = repo(t, {}, ({ write }) => { for (const name of names) write(name, "x\n"); });
  assert.deepEqual(parseDiff(text).map(file => file.path).sort(), [...names].sort());
});

test("binary, empty and mode-only files have no lines but still name themselves", (t) => {
  const text = repo(t, { "logo b/é.png": Buffer.from([0, 1, 2]), "run.sh": "echo\n" }, ({ root, write }) => {
    write("logo b/é.png", Buffer.from([0, 3, 4]));
    write("empty.txt", "");
    chmodSync(join(root, "run.sh"), 0o755);
  });
  assert.deepEqual(parseDiff(text).map(shape).sort(), [
    ["empty.txt", "add", 0, 0, false], ["logo b/é.png", "update", 0, 0, true], ["run.sh", "update", 0, 0, false],
  ]);
});

test("the PR flow says a file is binary, and folds only a file over the limit", (t) => {
  const text = repo(t, { "i.png": Buffer.from([0, 1]) }, ({ write }) => {
    write("i.png", Buffer.from([0, 2]));
    write("big.txt", "row\n".repeat(401));
  });
  const { files } = diffFiles(text);
  assert.deepEqual(files.map(file => [file.path, file.binary, file.folded, file.patch === undefined]), [["big.txt", false, true, true], ["i.png", true, false, false]]);
});

test("text that is no git diff has no files", () => {
  assert.deepEqual([parseDiff(""), parseDiff("warning: nothing\n")], [[], []]);
});
