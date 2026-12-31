// The step GET /api/factory-home serves: the PR list the PRs page last read, the run files and the notes, with no GitHub call.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { factoryHomeApi } from "../web/server/factory-home-api.ts";
import { createFactorySteps, PR_LIST_FRESH_MS } from "../web/server/factory-steps.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const HEAD = "a".repeat(40);
const RUN = "run1234567";
const row = (over = {}) => ({ project: "p", number: 7, url: "https://github.com/o/r/pull/7", branch: `team/${RUN}`, headSha: HEAD, task: null, approved: false, checks: "pending", ...over });
const list = (...prs) => ({ repos: [{ project: "p" }], prs });
const building = (over = {}) => ({ id: "t", title: "T", status: "building", progress: [{ at: 1, by: "claude#1", text: "PR #7" }], ...over });

function setup(t, run) {
  const cfg = { project: "p", stateDir: tempDir(t, "factory-steps-") };
  const dir = join(cfg.stateDir, "runner", "pattern-runs", "p");
  mkdirSync(dir, { recursive: true });
  if (run) writeFileSync(join(dir, `${RUN}.json`), JSON.stringify({ id: RUN, status: "running", live: [], instances: { reviewer: ["claude#rev"] }, ...run }));
  const steps = createFactorySteps({ sweeping: () => true });
  return { steps, stepOf: (task, now = NOW) => steps.stepsOf(cfg, [task], now).get("t"), cfg };
}

test("a cold list and one older than its limit both leave the task at Build", t => {
  const { steps, stepOf } = setup(t);
  assert.deepEqual(stepOf(building()), { step: "build" });
  steps.remember(list(row()), NOW);
  assert.deepEqual(stepOf(building(), NOW + 1000), { step: "check" });
  assert.deepEqual(stepOf(building(), NOW + PR_LIST_FRESH_MS), { step: "build" });
});

test("a repository GitHub did not answer for keeps its last list, which still ages out", t => {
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

test("the server remembers what the PRs page read, and loading the Factory page asks GitHub nothing", async t => {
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
  const step = async () => (await (await ui.factoryHome(new Request(`https://ui.example.test/api/factory-home${query}`))).json()).board[0].step;
  assert.equal(await step(), "build");
  assert.equal(calls, 0);
  assert.equal((await ui.prFlow(new Request(`https://ui.example.test/api/pr-flow${query}`))).status, 200);
  assert.equal(await step(), "check");
  assert.equal(calls, 1);
});
