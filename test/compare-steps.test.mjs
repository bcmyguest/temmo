// What marks Review done on an attempt's card: a reviewer's answer about the commit the attempt has now, and nothing less.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attemptViews, changeComparison, readComparison, writeComparison } from "../lib/comparison.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { createReviews } from "../web/server/compare-review.ts";
import { workReader } from "../web/server/compare-work.ts";
import { saveWorkOf } from "./helpers/compare-world.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const THREAD = "th_00000000000000dd";
const RESULT = { rows: [], pick: 1, why: "Smaller.", instead: "" };

test("an attempt is reviewed only by a finished answer about its present commit", async (t) => {
  const dir = tempDir(t, "temmo-compare-steps-");
  const root = join(dir, "repo");
  mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const cfg = { stateDir: join(dir, "state"), project: "p" };
  const label = (n) => String(n).repeat(16);
  const save = (n, text) => saveWorkOf({ root, cwd: join(dir, "wt-" + n), label: label(n), base, files: { "a.txt": text } });
  const commits = [1, 2].map((n) => save(n, `${n}\n`));
  for (const n of [1, 2]) writeOwned(cfg, { v: 1, address: "claude#" + label(n), peer: "claude", harness: "claude", label: label(n), session: label(n), project: "p", cwd: join(dir, "wt-" + n), attempt: { of: THREAD, n }, place: "openshell", status: "idle", approvals: [], lastReport: { outcome: "success", text: "" } });
  const attempts = [1, 2].map((n) => ({ n, harness: "claude", name: "Claude " + n, branch: "compare/00000000-" + n, state: "started" }));
  writeComparison(cfg, { v: 1, thread: THREAD, project: "p", prompt: "x", base, from: "main", createdAt: 1, attempts });
  const deps = { env: { PATH: process.env.PATH, HOME: dir }, now: Date.now, rootOf: () => root, runner: () => assert.fail("no session is needed") };
  const reviews = createReviews({ ...deps, work: workReader(deps) });
  const reviewed = (review) => {
    if (review) changeComparison(cfg, THREAD, (saved) => { saved.review = { at: 1, order: [2, 1], commits, past: [], ...review }; });
    const stored = readComparison(cfg, THREAD);
    return reviews.reviewed({ cfg }, { ...stored, attempts: attemptViews(cfg, stored, false, Date.now()), stopped: true });
  };
  assert.deepEqual(await reviewed(), [], "nobody asked for a review");
  assert.deepEqual(await reviewed({ state: "running" }), []);
  assert.deepEqual(await reviewed({ state: "done", reason: "You kept Claude 1 before the reviewer answered" }), []);
  assert.deepEqual(await reviewed({ state: "done", result: RESULT }), [1, 2]);
  save(2, "newer\n");
  assert.deepEqual(await reviewed(), [1], "the second one's work is newer than the review");
});
