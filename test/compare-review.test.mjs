// The blind reviewer (lib/attempt-review.ts, web/server/compare-review.ts): what it is given, what counts as an answer, and
// that its session starts once, survives a restart of the server and is closed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blindText, parseReview, reviewPrompt } from "../lib/attempt-review.ts";
import { attemptViews, readComparison, writeComparison } from "../lib/comparison.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { createReviews } from "../web/server/compare-review.ts";
import { workReader } from "../web/server/compare-work.ts";
import { saveWorkOf } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const THREAD = "th_00000000000000dd";
const ROW = { what: "How it works", A: "Keeps an index", B: "Asks the database" };
const ANSWER = { differences: [ROW], pick: "B", why: "Smaller.", instead: "Choose {A} if speed matters more." };
const nameOf = (n) => ["", "Claude", "Codex", "Cursor"][n];

test("names, branches and trailers are gone from what the reviewer reads", () => {
  const lines = [
    "+// written by Claude 2 on compare/00000000-2 with my-model-x", "+Co-Authored-By: Claude <noreply@anthropic.com>", " Assisted-by: Codex:gpt-5.2-codex",
    "+Generated with [Claude Code](https://claude.com)", "+cursor.next(); // Cursor said so", "+const claude_dir = CLAUDE;", "",
  ];
  const text = blindText(lines.join("\n"), ["Claude 2", "compare/00000000-2", "my-model-x"]);
  assert.doesNotMatch(text, /claude|codex|anthropic|gpt-|compare\/|my-model-x/i);
  assert.match(text, /\+cursor\.next\(\); \/\/ \[agent\] said so/);
  assert.equal(text.match(/\[line left out\]/g).length, 3);
  assert.equal(text.split("\n").length, lines.length, "no line is lost, so the diff still reads");
});

test("the prompt names the letters in play and no agent", () => {
  const prompt = reviewPrompt(["A", "B"]);
  assert.match(prompt, /A\.diff, compare-review\/B\.diff/);
  assert.doesNotMatch(prompt, /C\.diff|claude|codex/i);
  assert.match(reviewPrompt(["A", "B", "C"]), /C\.diff/);
});

test("letters become attempts, and any answer that is not as asked is refused", () => {
  const read = (answer, order = [2, 1]) => parseReview(typeof answer === "string" ? answer : JSON.stringify(answer), order, nameOf);
  assert.deepEqual(read("Here it is:\n```json\n" + JSON.stringify(ANSWER) + "\n```"), {
    rows: [{ label: "How it works", cells: [{ n: 1, text: "Asks the database" }, { n: 2, text: "Keeps an index" }] }],
    pick: 1, why: "Smaller.", instead: "Choose Codex if speed matters more.",
  });
  assert.equal(read({ ...ANSWER, pick: "none" }).pick, null);
  // The page shows names, so a letter in a cell has to become one.
  assert.equal(read({ ...ANSWER, differences: [{ what: "Speed", A: "Slower than {B}", B: "Fast" }] }).rows[0].cells[1].text, "Slower than Claude");
  for (const [bad, reason] of [
    ["I like B", /not JSON/], [{ ...ANSWER, pick: "C" }, /picks none/], [{ ...ANSWER, pick: undefined }, /picks none/], [{ ...ANSWER, differences: [] }, /0 differences/],
    [{ ...ANSWER, differences: Array.from({ length: 6 }, () => ROW) }, /6 differences/], [{ ...ANSWER, differences: [ROW, ROW] }, /twice/], [{ ...ANSWER, differences: [null] }, /name is missing/],
    [{ ...ANSWER, differences: [{ what: "x", A: "a" }] }, /text for B is missing/], [{ ...ANSWER, differences: [{ ...ROW, A: "x".repeat(201) }] }, /too long/],
    [{ ...ANSWER, why: " " }, /empty/], [{ ...ANSWER, instead: "Choose {C}." }, /does not exist/], ["null", /not JSON/],
  ]) assert.throws(() => read(bad), reason, JSON.stringify(bad));
});

/** Two finished attempts on record, and a runner that notes starts and closes. */
function world(t, { place = "openshell", answer = () => ({ status: 201, body: { session: "claude#" + "9".repeat(16) } }) } = {}) {
  const dir = tempDir(t, "temmo-compare-review-");
  const root = join(dir, "repo");
  mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const cfg = { stateDir: join(dir, "state"), project: "p" };
  const own = (n, fields = {}) => {
    const label = String(n || 9).repeat(16);
    writeOwned(cfg, { v: 1, address: "claude#" + label, peer: "claude", harness: "claude", label, session: label, project: "p", cwd: join(dir, "wt-" + n), attempt: { of: THREAD, n }, place, status: "idle", approvals: [], ...fields });
  };
  for (const [n, text] of [[1, "two by Claude\n"], [2, "three\n"]]) {
    saveWorkOf({ root, cwd: join(dir, "wt-" + n), label: String(n).repeat(16), base, files: { "a.txt": text } });
    own(n, { lastReport: { outcome: "success", text: "done" } });
  }
  const attempts = [1, 2].map((n) => ({ n, harness: "claude", model: "haiku", name: "Claude " + n, branch: "compare/00000000-" + n, state: "started" }));
  writeComparison(cfg, { v: 1, thread: THREAD, project: "p", prompt: "Make it fast, Claude", base, from: "main", createdAt: 1, attempts });
  const starts = [];
  const closed = [];
  const clock = { at: Date.now() };
  const runner = () => ({
    start: async (input) => { starts.push(input); return answer(); },
    close: async (address) => { closed.push(address); own(0, { status: "ended" }); return { status: 200, body: {} }; },
  });
  const deps = { env: { PATH: process.env.PATH, HOME: dir }, now: () => clock.at, rootOf: () => root, reviewPollMs: 20, runner };
  const serve = () => createReviews({ ...deps, work: workReader(deps) });
  const comparison = () => { const stored = readComparison(cfg, THREAD); return { ...stored, attempts: attemptViews(cfg, stored, false, clock.at), stopped: true }; };
  return { project: { cfg }, git, base, own, starts, closed, clock, serve, comparison, stored: () => readComparison(cfg, THREAD).review };
}

test("one reviewer starts, reads files without names, and is closed once it answered", async (t) => {
  const { serve, project, comparison, starts, closed, own, git, base, stored } = world(t);
  const reviews = serve();
  assert.equal(await reviews.view(project, comparison()), null, "nothing starts before the operator opens Compare");
  await Promise.all([reviews.open(project, comparison(), false), reviews.open(project, comparison(), false)]);
  await until(() => stored().state === "running");
  assert.equal(starts.length, 1);
  const [start] = starts;
  assert.deepEqual([start.harness, start.model, start.place, start.attempt], ["claude", "haiku", "openshell", { of: THREAD, n: 0 }]);
  assert.equal(git("rev-parse", start.base + "^"), base);
  assert.deepEqual(git("diff", "--name-only", base, start.base).split("\n"), ["compare-review/A.diff", "compare-review/B.diff", "compare-review/task.md"]);
  const given = git("diff", base, start.base) + git("log", "-1", "--format=%an %ae %B", start.base) + start.prompt;
  assert.doesNotMatch(given, /claude|compare\/00000000/i);
  const { order } = stored();
  assert.match(git("show", `${start.base}:compare-review/${"AB"[order.indexOf(2)]}.diff`), /\+three/);
  own(0, { status: "running" });
  assert.equal((await reviews.view(project, comparison())).state, "running");
  own(0, { lastReport: { outcome: "success", text: JSON.stringify(ANSWER) } });
  await until(() => stored().state === "done" && closed.length === 1);
  const view = await reviews.view(project, comparison());
  assert.equal(view.result.pick, order[1]);
  assert.equal(view.result.instead, `Choose Claude ${order[0]} if speed matters more.`);
  assert.equal(view.older, undefined);
  await reviews.open(project, comparison(), false);
  assert.equal(starts.length, 1, "opening Compare again costs nothing");
});

test("an unusable answer gives no suggestion, also when a new server reads it", async (t) => {
  const { serve, project, comparison, own, closed, stored } = world(t);
  await serve().open(project, comparison(), false);
  await until(() => stored().state === "running");
  own(0, { lastReport: { outcome: "success", text: "B is nicer" } });
  const view = await serve().view(project, comparison());
  assert.deepEqual([view.state, view.result], ["done", undefined]);
  assert.match(view.reason, /not JSON/);
  await until(() => closed.length >= 1);
});

test("a refused, slow or host-side review says why", async (t) => {
  const refused = world(t, { answer: () => ({ status: 409, body: { error: "6 sandboxes run already" } }) });
  const reviews = refused.serve();
  await reviews.open(refused.project, refused.comparison(), false);
  await until(() => refused.stored().state === "done");
  assert.equal(refused.stored().reason, "6 sandboxes run already");
  await until(async () => { await reviews.open(refused.project, refused.comparison(), true); return refused.starts.length === 2; });

  const slow = world(t);
  await slow.serve().open(slow.project, slow.comparison(), false);
  await until(() => slow.stored().state === "running");
  slow.own(0, { status: "running" });
  slow.clock.at += 16 * 60_000;
  await until(() => slow.stored().state === "done" && slow.closed.length > 0);
  assert.match(slow.stored().reason, /longer than 15 minutes/);

  const host = world(t, { place: "worktree" });
  await host.serve().open(host.project, host.comparison(), false);
  assert.match(host.stored().reason, /only in a sandbox/);
  assert.equal(host.starts.length, 0);
});
