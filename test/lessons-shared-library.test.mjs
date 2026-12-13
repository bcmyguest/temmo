import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LESSONS_CAP, lessonsFor, lessonsNote, migrateHarnessLibraries, projectLessonsDir, readLessons, readProjectLessons, storeLessons,
} from "../lib/lessons.ts";

const env = { TEMMO_LESSONS: "on" };
const stateDir = () => mkdtempSync(join(tmpdir(), "shared-lessons-"));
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

test("the shared library keeps the cap across every harness", () => {
  const sd = stateDir();
  const root = projectLessonsDir(sd, "proj");
  const many = Array.from({ length: LESSONS_CAP + 5 }, (_, i) => ({ cue: "a situation", lesson: `lesson number ${i}`, evidence: "seen" }));
  storeLessons(root, "claude", many.slice(0, LESSONS_CAP));
  storeLessons(root, "codex", many.slice(LESSONS_CAP));
  assert.equal(readLessons(root).length, LESSONS_CAP);
});
