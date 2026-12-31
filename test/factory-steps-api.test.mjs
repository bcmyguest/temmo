// The step GET /api/factory-home serves: the PR list the PRs page last read, the run files and the notes, with no GitHub call.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { factoryHomeApi } from "../web/server/factory-home-api.ts";
import { BACKOFF_MS, createFactorySteps, PR_LIST_FRESH_MS, REFRESH_MS } from "../web/server/factory-steps.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const HEAD = "a".repeat(40);
const RUN = "run1234567";
const row = (over = {}) => ({ project: "p", number: 7, url: "https://github.com/o/r/pull/7", branch: `team/${RUN}`, headSha: HEAD, task: null, approved: false, checks: "pending", ...over });
const list = (...prs) => ({ repos: [{ project: "p" }], prs });
const building = (over = {}) => ({ id: "t", title: "T", status: "building", progress: [{ at: 1, by: "claude#1", text: "PR #7" }], ...over });

function setup(t, run, list = async () => { throw new Error("no GitHub in this test"); }) {
  const cfg = { project: "p", stateDir: tempDir(t, "factory-steps-") };
  const dir = join(cfg.stateDir, "runner", "pattern-runs", "p");
  mkdirSync(dir, { recursive: true });
  if (run) writeFileSync(join(dir, `${RUN}.json`), JSON.stringify({ id: RUN, status: "running", live: [], instances: { reviewer: ["claude#rev"] }, ...run }));
  const steps = createFactorySteps({ sweeping: () => true, list });
  return { steps, stepOf: (task, now = NOW) => steps.read(cfg, [task], now).steps.get("t"), refreshing: (task, now) => steps.read(cfg, [task], now).refreshing, cfg };
}

test("no list, or one already old when the page opens, leaves the task at Build", t => {
  const cold = setup(t);
  assert.deepEqual(cold.stepOf(building()), { step: "build" });
  cold.steps.remember(list(row()), NOW);
  assert.deepEqual(cold.stepOf(building(), NOW + 1000), { step: "check" });
  const old = setup(t);
  old.steps.remember(list(row()), NOW);
  assert.deepEqual(old.stepOf(building(), NOW + PR_LIST_FRESH_MS), { step: "build" });
  assert.deepEqual(old.stepOf(building(), NOW + PR_LIST_FRESH_MS + 3000), { step: "build" }, "the next read of the same page does not bring the old list back");
});

test("a repository GitHub did not answer for keeps its last list, which ages out once the page is closed", t => {
  const { steps, stepOf } = setup(t);
  steps.remember(list(row()), NOW);
  steps.remember({ repos: [{ project: "p", error: "gh failed" }], prs: [] }, NOW + 1000);
  assert.deepEqual(stepOf(building(), NOW + 2000), { step: "check" });
  assert.deepEqual(stepOf(building(), NOW + PR_LIST_FRESH_MS), { step: "build" });
});

test("another project's PR and one only another task claims stay out", t => {
  const { steps, stepOf } = setup(t);
  steps.remember({ repos: [{ project: "q" }], prs: [row({ project: "q" })] }, NOW);
  assert.deepEqual(stepOf(building()), { step: "build" });
  steps.remember(list(row({ task: "other" })), NOW);
  assert.deepEqual(stepOf(building()), { step: "build" });
});

test("the newest of a task's open PRs decides", t => {
  const { steps, stepOf } = setup(t);
  steps.remember(list(row({ number: 9, task: "t", checks: "success" }), row({ task: "t", checks: "failure" })), NOW);
  assert.deepEqual(stepOf(building()), { step: "review" });
});

test("the run's live reviewer puts its task at Review; its approval of the PR's head puts it at Land", t => {
  const { steps, stepOf } = setup(t, { live: [{ role: "reviewer", index: 0 }] });
  assert.deepEqual(stepOf(building({ run: RUN })), { step: "review" });
  const approved = building({ progress: [{ at: 1, by: "claude#1", text: "PR #7" }, { at: 2, by: "claude#rev", text: `approved ${HEAD}` }] });
  steps.remember(list(row({ checks: "success" })), NOW);
  assert.deepEqual(stepOf(approved), { step: "land" });
  steps.remember(list(row({ checks: "success", headSha: "b".repeat(40) })), NOW);
  assert.deepEqual(stepOf(approved), { step: "review" }, "an approval of another head does not count");
});

test("the response carries each open task's step", async t => {
  const { steps, cfg } = setup(t);
  steps.remember(list(row({ checks: "failure" })), NOW);
  const projects = new Map([["p", { cfg, tasks: { list: () => [building()] } }]]);
  const response = factoryHomeApi(new Request("http://127.0.0.1/api/factory-home?project=p"), { caller: () => null, projects, hosted: false, now: () => NOW, started: () => true, steps });
  const [item] = (await response.json()).board;
  assert.deepEqual([item.id, item.step, item.failure], ["t", "check", "checks failed"]);
});

// Lets the refresh's promise callbacks run; the fake list settles without a timer.
const settle = () => new Promise(resolve => setImmediate(resolve));

test("ten page loads in a minute read GitHub once, and the next minute once more", async t => {
  let calls = 0;
  const { stepOf, refreshing } = setup(t, undefined, async () => { calls++; return list(row()); });
  assert.deepEqual(stepOf(building()), { step: "build" }, "the first load answers before GitHub does");
  assert.equal(refreshing(building(), NOW), true);
  await settle();
  for (let at = 1; at < 9; at++) assert.deepEqual(stepOf(building(), NOW + at * 6000), { step: "check" });
  assert.equal(calls, 1);
  assert.equal(refreshing(building(), NOW + REFRESH_MS), true);
  assert.equal(calls, 2);
});

test("a refresh still running holds back every other one", async t => {
  let calls = 0, answer;
  const { stepOf } = setup(t, undefined, () => { calls++; return new Promise(resolve => { answer = resolve; }); });
  for (const at of [0, 1, 2]) stepOf(building(), NOW + at * REFRESH_MS);
  assert.equal(calls, 1);
  answer(list(row()));
  await settle();
  assert.deepEqual(stepOf(building(), NOW + 2 * REFRESH_MS), { step: "check" });
});

test("no refresh without a building or review task that has a PR", t => {
  let calls = 0;
  const { refreshing } = setup(t, undefined, async () => { calls++; return list(); });
  for (const task of [building({ progress: [{ at: 1, by: "claude#1", text: "writing" }] }), building({ status: "blocked" }), building({ status: "ready" })]) assert.equal(refreshing(task, NOW), false);
  assert.equal(calls, 0);
});

for (const [how, fail] of [["an error row", async () => ({ repos: [{ project: "p", error: "gh failed" }], prs: [] })], ["a rejection", async () => { throw new Error("offline"); }]]) {
  test(`a failing GitHub (${how}) keeps the last step while the page is open, once a minute and then every five`, async t => {
    const calls = [];
    let now = NOW;
    const { steps, stepOf } = setup(t, undefined, () => { calls.push((now - NOW) / REFRESH_MS); return fail(); });
    steps.remember(list(row()), NOW);
    for (let minute = 0; minute <= 12; minute++) {
      now = NOW + minute * REFRESH_MS;
      assert.deepEqual(stepOf(building(), now), { step: "check" }, `minute ${minute}`);
      await settle();
    }
    assert.equal(BACKOFF_MS, 5 * REFRESH_MS);
    assert.deepEqual(calls, [1, 2, 7, 12]);
  });
}

test("a hosted server refuses the page and reads no PR list", async t => {
  let calls = 0;
  const { steps, cfg } = setup(t, undefined, async () => { calls++; return list(row()); });
  const projects = new Map([["p", { cfg, tasks: { list: () => [building()] } }]]);
  const response = factoryHomeApi(new Request("http://127.0.0.1/api/factory-home?project=p"), { caller: () => null, projects, hosted: true, now: () => NOW, started: () => true, steps });
  assert.equal(response.status, 403);
  assert.equal(calls, 0);
});

test("the server reads the PR list behind the first page load, and a list the PRs page read spares a second", async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator", HOME: tempDir(t, "factory-steps-home-") });
  const cfg = loadConfig(env);
  let calls = 0;
  const prFlow = { projects: async () => { calls++; return { repos: [{ project: cfg.project }], prs: [row({ project: cfg.project, task: null })] }; } };
  const ui = createUi({ cfg, allowedOrigin: "https://ui.example.test", env, prFlow });
  t.after(() => ui.close());
  const { openTasks } = await import("../lib/tasks.ts");
  const tasks = openTasks(cfg.project, env);
  const added = await tasks.add({ title: "Bar" });
  await tasks.update(added.id, { status: "building", progress: { by: "claude#1", text: "PR #7" } });
  const query = `?project=${encodeURIComponent(cfg.project)}`;
  const load = async () => { const body = await (await ui.factoryHome(new Request(`https://ui.example.test/api/factory-home${query}`))).json(); return [body.board[0].step, body.refreshing]; };
  assert.deepEqual(await load(), ["build", true]);
  await settle();
  assert.deepEqual(await load(), ["check", undefined]);
  assert.equal(calls, 1);
  assert.equal((await ui.prFlow(new Request(`https://ui.example.test/api/pr-flow${query}`))).status, 200);
  assert.deepEqual(await load(), ["check", undefined]);
  assert.equal(calls, 2, "only the PRs page's own read is added");
});
