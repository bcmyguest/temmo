// Attempts of a comparison in the runner (lib/attempts.ts): one start gap for all, a branch and sandbox each on the
// same commit, and no messages between them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { attemptField, rivals } from "../lib/attempts.ts";
import { sendMessage } from "../lib/messaging.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createStartGap } from "../runner/start-gap.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const OF = "th_00000000000000aa";

async function world(t, options = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const adapters = ["claude", "codex"].map((harness) => {
    const adapter = createFakeAdapter({ harness });
    adapter.capabilities = { ...adapter.capabilities, places: ["folder", "worktree", "openshell"], openshellStarts: true };
    return adapter;
  });
  const { runner } = makeRunner(ctx, adapters, options);
  await runner.boot();
  t.after(() => runner.stop());
  const base = execFileSync("git", ["-C", ctx.root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const attempt = (n, harness, fields = {}) => runner.start({ project: "demo", harness, prompt: "hang on this", place: "openshell", base, branch: `compare/aa-${n}`, attempt: { of: OF, n }, system: false, ...fields });
  return { ctx, adapters, runner, base, attempt };
}

test("two attempts start at once on one commit, each with its own branch and sandbox", async (t) => {
  const { ctx, adapters, base, attempt } = await world(t, { startGapMs: 10_000 });
  await attempt(1, "claude");
  await attempt(2, "claude");
  const opened = adapters[0].calls.filter((call) => call.op === "open").map((call) => call.options.cwd);
  assert.equal(new Set(opened).size, 2);
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  assert.deepEqual(opened.map((cwd) => git(cwd, "rev-parse", "HEAD")), [base, base]);
  assert.deepEqual(opened.map((cwd) => git(cwd, "branch", "--show-current")), ["compare/aa-1", "compare/aa-2"]);
  // The stamp that keeps siblings from reading each other (test/compare-mail.test.mjs).
  assert.deepEqual(adapters[0].calls.filter((call) => call.op === "open").map((call) => call.options.env.TEMMO_ATTEMPT), [`${OF}:1`, `${OF}:2`]);
  assert.deepEqual(listOwned(ctx.cfg).map((record) => record.attempt).sort((a, b) => a.n - b.n), [{ of: OF, n: 1 }, { of: OF, n: 2 }]);
  await assert.rejects(attempt(3, "codex", { attempt: { of: "th_00000000000000bb", n: 1 } }), /Wait 10 seconds/);
});

test("a malformed attempt, or one without a base and a branch, starts nothing", async (t) => {
  const { adapters, attempt } = await world(t);
  for (const fields of [{ attempt: { of: "../x", n: 1 } }, { attempt: { of: OF, n: 4 } }, { attempt: "1" }, { base: undefined }, { branch: undefined }, { place: "folder", base: undefined, branch: undefined }]) {
    await assert.rejects(attempt(1, "claude", fields), (error) => error.status === 400, JSON.stringify(fields));
  }
  assert.equal(adapters[0].calls.filter((call) => call.op === "open").length, 0);
});

test("the gap lets in the attempts of one comparison and nobody else", () => {
  const gap = createStartGap(10_000, () => 100_000);
  assert.ok(gap.left(OF) <= 0);
  gap.take("", OF);
  assert.equal(gap.left(), 10_000);
  assert.equal(gap.left("th_00000000000000bb"), 10_000);
  assert.ok(gap.left(OF) <= 0);
  gap.take("", OF);
  gap.take("", OF);
  assert.equal(gap.left(OF), 10_000, "three attempts are the most one comparison has");
});

test("rivals are two attempts of one comparison", () => {
  const a = { attempt: { of: OF, n: 1 } };
  assert.equal(rivals(a, { attempt: { of: OF, n: 2 } }), true);
  assert.equal(rivals(a, { attempt: { of: "th_00000000000000bb", n: 2 } }), false);
  assert.equal(rivals(a, {}), false);
  assert.equal(rivals({}, {}), false);
  assert.equal(attemptField(undefined), null);
});

test("a message from one attempt never reaches the other", async (t) => {
  const { ctx, adapters: [, codex], runner, attempt } = await world(t, { watch: true });
  const first = (await attempt(1, "claude", { prompt: "do it" })).session;
  const second = (await attempt(2, "codex", { prompt: "do it" })).session;
  const other = (await attempt(3, "codex", { prompt: "do it", attempt: undefined, base: undefined, branch: undefined })).session;
  const sends = () => codex.calls.filter((call) => call.op === "send").map((call) => call.text);
  await until(() => sends().length === 2 && [first, second, other].every((address) => runner.get(address).status === "idle"), "the first turns");
  const [peer, session] = first.split("#");
  for (const [to, body] of [[second, "RIVAL-TEXT"], [other, "OTHER-TEXT"]]) await sendMessage({ ...ctx.cfg, peer, session }, to, body);
  await until(() => sends().some((text) => text.includes("OTHER-TEXT")), "the unrelated message");
  assert.ok(!sends().some((text) => text.includes("RIVAL-TEXT")));
});

test("the reviewer's own words end up on its record, where its answer is read", async (t) => {
  const { ctx, runner, attempt } = await world(t);
  const { session } = await attempt(0, "claude", { prompt: "compare them" });
  await until(() => runner.get(session).status === "idle" && listOwned(ctx.cfg)[0].lastReport, "the end of its turn");
  const { outcome, text } = listOwned(ctx.cfg)[0].lastReport;
  assert.equal(outcome, "success");
  assert.match(text, /^echo: compare them/);
});
