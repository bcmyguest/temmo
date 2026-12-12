// tools/tla-tie.mjs commitSubjects: a base or head commit missing from the CI checkout must not fail the tla-tie job.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkMap, commitSubjects, reviewChange } from "../tools/tla-tie.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();
const gitLog = (cwd) => (range) => git(cwd, "log", "--no-merges", "--format=%s", range);

test("subjects come from base..head when both commits are present", (t) => {
  const dir = tempDir(fileEnd, "tla-tie-commits-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "a.txt"), "1\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "checkout", "-q", "-b", "work");
  writeFileSync(path.join(dir, "a.txt"), "2\n");
  git(dir, "commit", "-q", "-am", "fix(lock): race");
  const subjects = commitSubjects({ base: "main", head: "work", log: gitLog(dir), fallback: ["from github"] });
  assert.deepEqual(subjects, ["fix(lock): race"]);
});

test("a base commit missing from the checkout falls back to the commits danger reports", (t) => {
  const dir = tempDir(fileEnd, "tla-tie-commits-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "a.txt"), "1\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "chore: base");
  const subjects = commitSubjects({ base: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef", head: "HEAD", log: gitLog(dir), fallback: ["feat: from github"] });
  assert.deepEqual(subjects, ["feat: from github"]);
});

test("a head commit missing from the checkout falls back too, and with no fallback the list is empty", (t) => {
  const dir = tempDir(fileEnd, "tla-tie-commits-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "a.txt"), "1\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "chore: base");
  assert.deepEqual(commitSubjects({ base: "main", head: "cafebabecafebabecafebabecafebabecafebabe", log: gitLog(dir), fallback: ["feat: x"] }), ["feat: x"]);
  assert.deepEqual(commitSubjects({ base: "main", head: "cafebabecafebabecafebabecafebabecafebabe", log: gitLog(dir) }), []);
});

test("a log function that throws for any reason is not fatal", () => {
  const log = () => { throw new Error("fatal: ambiguous argument"); };
  assert.deepEqual(commitSubjects({ base: "origin/main", head: "HEAD", log, fallback: ["fix: y"] }), ["fix: y"]);
});

test("a checkMap-only failure is the only kind that is a problem; review warnings stay warnings", () => {
  const broken = { entries: [{ name: "Lock", spec: "spec/tla/Lock.tla", files: ["lib/lock.ts"], switches: ["Gone"] }] };
  const files = { "spec/tla/Lock.tla": "CONSTANTS\n  Fix\n\nVARIABLES x\n", "spec/tla/Lock.cfg": "CONSTANTS\n  Fix = TRUE\n" };
  const read = (file) => files[file] ?? null;
  const problems = checkMap(broken, read);
  assert.match(problems[0], /Gone is not a CONSTANT/);
  // With the subjects gone (missing commits), the review yields warnings only, never problems.
  const warnings = reviewChange({ map: broken, baseMap: broken, files: ["lib/lock.ts"], subjects: [] });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /spec\/tla\/Lock\.tla did not/);
  const fixWarnings = reviewChange({ map: broken, baseMap: { entries: [] }, files: ["lib/lock.ts"], subjects: ["fix(lock): race"] });
  assert.equal(fixWarnings.length, 1);
  assert.equal(checkMap({ entries: [] }, read).length, 0);
});
