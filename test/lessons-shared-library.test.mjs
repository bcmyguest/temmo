import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LESSONS_CAP, lessonsFor, lessonsNote, migrateHarnessLibraries, projectLessonsDir, readLessons, readProjectLessons, storeLessons,
} from "../lib/lessons.ts";

const env = { TEMMO_LESSONS: "on" };
const dirs = [];
const stateDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-lessons-"));
  dirs.push(dir);
  return dir;
};
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const words = (lessons) => lessons.map((l) => l.lesson).sort();

test("the per-harness libraries fold into one shared library, tagged by harness, and a second run changes nothing", () => {
  const sd = stateDir();
  const root = projectLessonsDir(sd, "proj");
  for (const [harness, list] of [
    ["claude", [{ cue: "editing a file", lesson: "Read the file first.", evidence: "stale edit", at: 1_000, promoted: "task-1" }]],
    ["codex", [
      { cue: "editing a file", lesson: "read the file first", evidence: "same wording from codex", at: 2_000 },
      { cue: "running tests", lesson: "Run one test file before the suite.", evidence: "suite was slow", at: 3_000 },
    ]],
  ]) {
    mkdirSync(join(root, harness), { recursive: true });
    writeFileSync(join(root, harness, "lessons.json"), JSON.stringify(list));
  }
  assert.equal(migrateHarnessLibraries(root), 2, "two new entries; the repeat of a claude lesson folds into the first, adding no entry");
  const after = readLessons(root);
  assert.deepEqual(words(after), ["Read the file first.", "Run one test file before the suite."]);
  const read = after.find((l) => l.lesson === "Read the file first.");
  assert.deepEqual(read.harnesses, ["claude", "codex"]);
  assert.equal(read.promoted, "task-1", "the promoted field survives the fold");
  assert.equal(read.evidence, "stale edit", "the evidence of the first copy is kept");
  assert.match(readFileSync(join(root, "EXPERIENCE.md"), "utf8"), /\*\*harnesses\*\*: claude, codex/);

  assert.equal(migrateHarnessLibraries(root), 0, "a second run folds nothing");
  assert.deepEqual(readLessons(root), after, "a second run changes nothing");
});

test("a start reads its harness's lessons and the all-harness ones, never another harness's", () => {
  const sd = stateDir();
  const root = projectLessonsDir(sd, "proj");
  storeLessons(root, "claude", [{ cue: "a claude situation", lesson: "claude only lesson", evidence: "e1" }]);
  storeLessons(root, "codex", [{ cue: "a codex situation", lesson: "codex only lesson", evidence: "e2" }]);
  storeLessons(root, "all", [{ cue: "any situation", lesson: "shared lesson", evidence: "e3" }]);

  assert.deepEqual(words(lessonsFor(readLessons(root), "claude")), ["claude only lesson", "shared lesson"]);
  assert.deepEqual(words(lessonsFor(readLessons(root), "codex")), ["codex only lesson", "shared lesson"]);

  const note = lessonsNote(sd, "proj", "claude", env);
  assert.match(note, /claude only lesson/);
  assert.match(note, /shared lesson/);
  assert.doesNotMatch(note, /codex only lesson/);
  assert.doesNotMatch(lessonsNote(sd, "proj", "codex", env), /claude only lesson/);

  const byHarness = readProjectLessons(sd, "proj");
  assert.deepEqual(words(byHarness.claude), ["claude only lesson"]);
  assert.deepEqual(words(byHarness.codex), ["codex only lesson"]);
  assert.deepEqual(words(byHarness.all), ["shared lesson"], "a lesson for every harness is grouped under all");
});

test("the cap applies per harness tag: each harness keeps its newest LESSONS_CAP, so across two harnesses more than the cap is kept", () => {
  const sd = stateDir();
  const root = projectLessonsDir(sd, "proj");
  const many = Array.from({ length: LESSONS_CAP + 5 }, (_, i) => ({ cue: "a situation", lesson: `lesson number ${i}`, evidence: "seen" }));
  storeLessons(root, "claude", many);
  storeLessons(root, "codex", [{ cue: "a codex situation", lesson: "one codex lesson", evidence: "e" }]);
  const kept = readLessons(root);
  assert.equal(readProjectLessons(sd, "proj").claude.length, LESSONS_CAP);
  assert.equal(kept.length, LESSONS_CAP + 1);
});

test("the migration keeps every harness's lessons up to the cap each: 40 claude and 40 codex all survive", () => {
  const sd = stateDir();
  const root = projectLessonsDir(sd, "proj");
  for (const harness of ["claude", "codex"]) {
    mkdirSync(join(root, harness), { recursive: true });
    const list = Array.from({ length: LESSONS_CAP }, (_, i) => ({ cue: "a situation", lesson: `${harness} lesson ${i}`, evidence: "e", at: 1_000 + i }));
    writeFileSync(join(root, harness, "lessons.json"), JSON.stringify(list));
  }
  assert.equal(migrateHarnessLibraries(root), 2 * LESSONS_CAP);
  assert.equal(readLessons(root).length, 2 * LESSONS_CAP, "no migrated lesson is dropped");
  assert.equal(readProjectLessons(sd, "proj").codex.length, LESSONS_CAP);
});

test("a repeat from another harness merges its stats and keeps a promoted task", () => {
  const sd = stateDir();
  const root = projectLessonsDir(sd, "proj");
  mkdirSync(join(root, "claude"), { recursive: true });
  mkdirSync(join(root, "codex"), { recursive: true });
  writeFileSync(join(root, "claude", "lessons.json"), JSON.stringify([
    { cue: "a situation", lesson: "shared wording", evidence: "first", at: 1_000, seen: 2, lastAt: 5_000, also: ["a"], promoted: "task-9" },
  ]));
  writeFileSync(join(root, "codex", "lessons.json"), JSON.stringify([
    { cue: "a situation", lesson: "Shared wording", evidence: "second", at: 2_000, seen: 3, lastAt: 9_000, also: ["b", "c"] },
  ]));
  migrateHarnessLibraries(root);
  const [only] = readLessons(root);
  assert.equal(only.seen, 5);
  assert.equal(only.lastAt, 9_000);
  assert.deepEqual(only.also, ["b", "c"]);
  assert.equal(only.promoted, "task-9");
  assert.deepEqual(only.harnesses, ["claude", "codex"]);
});
