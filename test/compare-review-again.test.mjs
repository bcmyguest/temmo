// The review that starts again after a follow-up (web/server/compare-review.ts): once per new set of commits, and never for
// a change nobody asked for or for no change at all.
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

const THREAD = "th_00000000000000ab";
const ANSWER = JSON.stringify({ differences: [{ what: "How it works", A: "One way", B: "Another" }], pick: "A", why: "Smaller.", instead: "Choose {B} for speed." });

/** Polls an async check; the shared until() takes only a sync one. */
async function eventually(check) {
  for (const end = Date.now() + 8_000; !await check();) {
    assert.ok(Date.now() < end, "timed out");
    await new Promise((next) => setTimeout(next, 10));
  }
}

/** Two finished attempts whose first review is done; `answer` is what each reviewer says. */
async function reviewed(t, { answer = ANSWER } = {}) {
  const dir = tempDir(t, "temmo-review-again-");
  const root = join(dir, "repo");
  mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const cfg = { stateDir: join(dir, "state"), project: "p" };
  const own = (label, n, fields) => writeOwned(cfg, { v: 1, address: "claude#" + label, peer: "claude", harness: "claude", label, session: label, project: "p", cwd: join(dir, "wt-" + n), attempt: { of: THREAD, n }, place: "openshell", status: "idle", approvals: [], lastReport: { outcome: "success", text: "done" }, ...fields });
  const work = (n, text) => saveWorkOf({ root, cwd: join(dir, "wt-" + n), label: String(n).repeat(16), base, files: { "a.txt": text } });
  for (const n of [1, 2]) { work(n, "first " + n + "\n"); own(String(n).repeat(16), n); }
  writeComparison(cfg, { v: 1, thread: THREAD, project: "p", prompt: "Make it fast", base, from: "main", createdAt: 1, attempts: [1, 2].map((n) => ({ n, harness: "claude", name: "Claude " + n, branch: "compare/00000000-" + n, state: "started" })) });
  const starts = [];
  const held = { answer: true };
  const reviewer = (k) => String(k).padStart(16, "a");
  const runner = () => ({
    start: async (input) => { starts.push(input); own(reviewer(starts.length), 0, held.answer ? { lastReport: { outcome: "success", text: answer } } : { status: "running", lastReport: undefined }); return { status: 201, body: { session: "claude#" + reviewer(starts.length) } }; },
    close: async (address) => { await held.closing; own(address.slice(7), 0, { status: "ended" }); return { status: 200, body: {} }; },
  });
  const deps = { env: { PATH: process.env.PATH, HOME: dir }, now: Date.now, rootOf: () => root, reviewPollMs: 20, runner };
  const reviews = createReviews({ ...deps, work: workReader(deps) });
  const comparison = () => { const stored = readComparison(cfg, THREAD); return { ...stored, attempts: attemptViews(cfg, stored, false, Date.now()), stopped: true }; };
  const done = () => eventually(async () => (await reviews.view({ cfg }, comparison()))?.state === "done");
  // One opening of Compare, and the review it may start.
  const open = async (again = false) => { await reviews.open({ cfg }, comparison(), again); if (held.answer) await done(); return starts.length; };
  const followUp = (...ns) => changeComparison(cfg, THREAD, (saved) => { saved.followUps = [...(saved.followUps ?? []), { at: Date.now(), text: "More", to: ns.map((n) => ({ n, id: "1" })) }]; });
  assert.equal(await open(), 1);
  return { open, followUp, work, starts, held, git, done, own, reviewer, view: () => reviews.view({ cfg }, comparison()) };
}

test("new work after a follow-up is reviewed once per set of commits", async (t) => {
  const { open, followUp, work, starts, git, view } = await reviewed(t);
  followUp(1, 2);
  assert.equal(await open(), 1, "nothing changed yet");
  work(1, "second 1\n");
  await Promise.all([open(), open()]);
  assert.equal(starts.length, 2);
  assert.match(git("show", `${starts[1].base}:compare-review/task.md`), /Follow-up 1, sent to all changes:\nMore/);
  assert.equal((await view()).older, undefined);
  assert.equal((await view()).again, true);
  assert.equal(await open(), 2);
  followUp(2);
  assert.equal(await open(), 2, "a follow-up that changed nothing");
  work(2, "second 2\n");
  assert.equal(await open(), 3);
});

test("a change nobody asked for waits for the button", async (t) => {
  const { open, followUp, work, view } = await reviewed(t);
  followUp(2);
  work(1, "by itself\n");
  assert.equal(await open(), 1);
  assert.equal((await view()).older, true);
  assert.equal(await open(true), 2);
});

test("a review without a usable answer is not repeated by itself", async (t) => {
  const { open, followUp, work } = await reviewed(t, { answer: "I like A" });
  followUp(1);
  work(1, "second\n");
  assert.equal(await open(), 2);
  assert.equal(await open(), 2);
  assert.equal(await open(), 2);
});

test("a follow-up during a review is reviewed after that one ends", async (t) => {
  const { open, followUp, work, starts, held, own, reviewer, done, view } = await reviewed(t);
  held.answer = false;
  followUp(1);
  work(1, "second\n");
  await open();
  await eventually(() => starts.length === 2);
  work(1, "third\n");
  assert.equal(await open(), 2, "one reviewer at a time");
  own(reviewer(2), 0, { lastReport: { outcome: "success", text: ANSWER } });
  let closed;
  held.closing = new Promise((next) => { closed = next; });
  await done();
  assert.equal((await view()).older, true);
  held.answer = true;
  const next = open();
  assert.equal(starts.length, 2, "the last reviewer's sandbox is still there");
  closed();
  assert.equal(await next, 3);
});
