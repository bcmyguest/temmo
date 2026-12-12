// Harness² v2 step 5: one shared lesson library per project, tagged by harness; per-harness libraries fold into it once.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { foldHarnessLibraries, lessonKey, lessonsDir, lessonsNote, readLessons, readProjectLessons, storeLessons, LESSONS_CAP } from "../lib/lessons.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ON = { TEMMO_LESSONS: "on" };

function legacy(sd, harness, entries) {
  const dir = join(sd, "proj", "harness-lessons", harness);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lessons.json"), JSON.stringify(entries));
}

const shared = (sd) => join(sd, "proj", "harness-lessons");

test("one library per project: lessonsDir ignores the harness and writes one lessons.json", (t) => {
  const sd = tempDir(t, "shared-lib-");
  const root = lessonsDir(sd, "proj");
  assert.equal(root, shared(sd));
  storeLessons(root, "claude", [{ cue: "pushing work", lesson: "push the branch", evidence: "push to main refused", at: 1000 }]);
  storeLessons(root, "codex", [{ cue: "editing", lesson: "read the file first", evidence: "stale edit", at: 2000 }]);
  assert.equal(readLessons(root).length, 2);
  assert.deepEqual(readLessons(root).map((l) => l.harnesses), [["claude"], ["codex"]]);
});

test("the per-harness libraries fold into the shared one with harness tags, keeping evidence and promoted", (t) => {
  const sd = tempDir(t, "shared-fold-");
  legacy(sd, "claude", [
    { cue: "pushing work", lesson: "push the branch, never main", evidence: "push to main refused", at: 1000, seen: 3, lastAt: 3000, also: ["second push refused"], promoted: "task-7" },
    { cue: "any session", lesson: "run the tests before the PR", evidence: "PR failed CI", at: 1500 },
  ]);
  legacy(sd, "codex", [
    { cue: "editing", lesson: "Read the file first.", evidence: "stale edit", at: 2000 },
    { cue: "pushing work", lesson: "PUSH THE BRANCH, NEVER MAIN", evidence: "codex push refused", at: 2500 },
  ]);
  const root = shared(sd);
  assert.equal(foldHarnessLibraries(root), 2);
  const lessons = readLessons(root);
  const push = lessons.find((l) => lessonKey(l.lesson) === "push the branch never main");
  assert.deepEqual([...push.harnesses].sort(), ["claude", "codex"]);
  assert.equal(push.evidence, "push to main refused");
  assert.equal(push.promoted, "task-7");
  assert.equal(push.seen, 3);
  assert.ok(push.also.includes("codex push refused"));
  assert.deepEqual(lessons.find((l) => lessonKey(l.lesson) === "read the file first").harnesses, ["codex"]);
  assert.deepEqual(lessons.find((l) => lessonKey(l.lesson) === "run the tests before the pr").harnesses, ["claude"]);
  assert.equal(existsSync(join(root, "claude", "lessons.json")), false, "the folded file is moved aside");
  assert.match(readFileSync(join(root, "EXPERIENCE.md"), "utf8"), /## pushing work/);
});

test("folding twice changes nothing", (t) => {
  const sd = tempDir(t, "shared-twice-");
  legacy(sd, "claude", [{ cue: "pushing work", lesson: "push the branch", evidence: "refused", at: 1000 }]);
  legacy(sd, "codex", [{ cue: "pushing work", lesson: "push the branch", evidence: "refused again", at: 1100 }]);
  const root = shared(sd);
  lessonsDir(sd, "proj");
  const once = [readFileSync(join(root, "lessons.json"), "utf8"), readFileSync(join(root, "EXPERIENCE.md"), "utf8")];
  assert.equal(foldHarnessLibraries(root), 0);
  lessonsDir(sd, "proj");
  assert.deepEqual([readFileSync(join(root, "lessons.json"), "utf8"), readFileSync(join(root, "EXPERIENCE.md"), "utf8")], once);
});

test("the start note selects lessons tagged for the starting harness or for all", (t) => {
  const sd = tempDir(t, "shared-tags-");
  const root = lessonsDir(sd, "proj");
  storeLessons(root, "claude", [{ cue: "pushing work", lesson: "claude-only lesson", evidence: "e1", at: 1000 }]);
  storeLessons(root, "codex", [{ cue: "editing", lesson: "codex-only lesson", evidence: "e2", at: 2000 }]);
  storeLessons(root, "all", [{ cue: "any session", lesson: "shared lesson", evidence: "e3", at: 3000 }]);
  const claude = lessonsNote(sd, "proj", "claude", ON);
  const codex = lessonsNote(sd, "proj", "codex", ON);
  assert.match(claude, /claude-only lesson/);
  assert.match(claude, /shared lesson/);
  assert.doesNotMatch(claude, /codex-only lesson/);
  assert.match(codex, /codex-only lesson/);
  assert.match(codex, /shared lesson/);
  assert.doesNotMatch(codex, /claude-only lesson/);
});

test("the cap keeps the newest LESSONS_CAP per tag, so one harness cannot evict another's lessons", (t) => {
  const sd = tempDir(t, "shared-cap-");
  const root = lessonsDir(sd, "proj");
  const entries = Array.from({ length: LESSONS_CAP + 5 }, (_, i) => ({ cue: "editing", lesson: `lesson ${i}`, evidence: `e${i}`, at: 1000 + i }));
  storeLessons(root, "claude", entries);
  storeLessons(root, "codex", [{ cue: "editing", lesson: "codex lesson", evidence: "c1", at: 500 }]);
  const kept = readLessons(root);
  assert.equal(kept.filter((l) => l.harnesses.includes("claude")).length, LESSONS_CAP);
  assert.ok(kept.some((l) => l.lesson === `lesson ${LESSONS_CAP + 4}`));
  assert.ok(!kept.some((l) => l.lesson === "lesson 0"));
  assert.ok(kept.some((l) => l.lesson === "codex lesson"), "the oldest codex lesson survives the claude cap");
});

test("folding two full legacy libraries keeps LESSONS_CAP per harness, not LESSONS_CAP in all", (t) => {
  const sd = tempDir(t, "shared-two-full-");
  const full = (harness, base) => Array.from({ length: LESSONS_CAP }, (_, i) => ({ cue: "editing", lesson: `${harness} lesson ${i}`, evidence: `e${i}`, at: base + i }));
  legacy(sd, "claude", full("claude", 1000));
  legacy(sd, "codex", full("codex", 5000));
  const root = lessonsDir(sd, "proj");
  const kept = readLessons(root);
  assert.equal(kept.length, 2 * LESSONS_CAP);
  assert.equal(readLessons(root).filter((l) => l.harnesses.includes("claude")).length, LESSONS_CAP);
  assert.match(lessonsNote(sd, "proj", "claude", ON), /claude lesson 39/);
});

test("a fold that loses the race for a harness skips it instead of throwing", (t) => {
  const sd = tempDir(t, "shared-race-");
  legacy(sd, "claude", [{ cue: "editing", lesson: "race lesson", evidence: "e", at: 1000 }]);
  const root = shared(sd);
  const folded = foldHarnessLibraries(root, { afterRead: (file) => rmSync(file) });
  assert.equal(folded, 0);
  assert.equal(readLessons(root).length, 1);
});

test("the project view groups the shared library by harness tag", (t) => {
  const sd = tempDir(t, "shared-view-");
  const root = lessonsDir(sd, "proj");
  storeLessons(root, "claude", [{ cue: "pushing work", lesson: "push the branch", evidence: "e1", at: 1000 }]);
  storeLessons(root, "codex", [{ cue: "pushing work", lesson: "push the branch", evidence: "e2", at: 1100 }, { cue: "editing", lesson: "read first", evidence: "e3", at: 1200 }]);
  const view = readProjectLessons(sd, "proj");
  assert.deepEqual(Object.keys(view).sort(), ["claude", "codex"]);
  assert.deepEqual(view.claude.map((l) => l.lesson), ["push the branch"]);
  assert.deepEqual(view.codex.map((l) => l.lesson).sort(), ["push the branch", "read first"]);
});
