// One PR-to-task map (lib/pr-task.ts): the merge sweep, the forge path and the Home Land merge tap find a PR's task the same way.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadProjects } from "../lib/config.ts";
import { LandRefused } from "../lib/land.ts";
import { prRows } from "../lib/pr-flow.ts";
import { taskOfPr } from "../lib/pr-task.ts";
import { createFileBackend, taskStoreFile } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const pr = { number: 7, branch: "team/run7xx", head: SHA };
const REVIEWER = "run:run7xx#reviewer";

test("a PR's task is the one whose progress links the PR or its branch, unless that is ambiguous", () => {
  const built = { id: "a", progress: [{ by: "claude#b1", text: "opened https://github.com/o/r/pull/7 from team/run7xx" }] };
  const other = { id: "b", progress: [{ by: "claude#b2", text: "opened https://github.com/o/r/pull/70 from team/run70xx" }] };
  assert.equal(taskOfPr([other, built], pr)?.id, "a");
  assert.equal(taskOfPr([built, { ...other, progress: [{ by: "x", text: "also built team/run7xx" }] }], pr), undefined);
});

test("several tasks name the branch: the one a reviewer approved at another head is the PR's", () => {
  const named = { id: "a", progress: [{ by: "claude#b1", text: "built team/run7xx" }] };
  const approved = { id: "c", progress: [{ by: "claude#b2", text: "built team/run7xx" }, { by: REVIEWER, text: `approved ${OTHER}` }] };
  assert.equal(taskOfPr([named, approved], pr, { reviewers: new Set([REVIEWER]) })?.id, "c");
  assert.equal(taskOfPr([named, approved], pr), undefined, "with no reviewer in scope the link alone is ambiguous");
});

test("the phone list uses the run's taskId to pick between tasks that name the branch", () => {
  const prs = [{ number: 7, title: "t", url: "u", headRefName: "team/run7xx", headRefOid: SHA, additions: 1, deletions: 1, statusCheckRollup: [] }];
  const tasks = [
    { id: "a", progress: [{ by: "claude#b1", text: "built team/run7xx" }] },
    { id: "b", progress: [{ by: "claude#b2", text: "built team/run7xx" }] },
  ];
  const runOf = (id) => (id === "run7xx" ? { id, taskId: "b" } : undefined);
  assert.equal(prRows(prs, tasks, false, () => new Set(), runOf)[0].task, "b");
  assert.equal(prRows(prs, tasks, false)[0].task, null, "without the run, two links name no task");
});

test("a reviewer's approval at this head names the task over a progress link", () => {
  const linked = { id: "a", progress: [{ by: "claude#b1", text: "built team/run7xx" }] };
  const approved = { id: "c", progress: [{ by: REVIEWER, text: `approved ${SHA}` }] };
  assert.equal(taskOfPr([linked, approved], pr, { reviewers: new Set([REVIEWER]) })?.id, "c");
  assert.equal(taskOfPr([linked, approved], pr)?.id, "a", "a reviewer outside the scope does not approve");
});

test("the review of this branch at this head links its task without a progress line", () => {
  const reviewed = { id: "r", review: { branch: "team/run7xx", commit: SHA, decision: null } };
  assert.equal(taskOfPr([{ id: "x" }, reviewed], pr)?.id, "r");
  assert.equal(taskOfPr([{ id: "x" }, reviewed], { ...pr, head: OTHER })?.id, "r", "the branch's review links at any head");
  assert.equal(taskOfPr([{ id: "x" }, reviewed], { ...pr, branch: "team/other7xx", head: OTHER }), undefined);
});

async function setup(t) {
  const root = realpathSync(tempDir(t, "pr-task-link-"));
  const host = join(root, "host");
  mkdirSync(host);
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  mkdirSync(join(root, ".config", "temmo"), { recursive: true });
  writeFileSync(join(root, ".config/temmo/projects.json"), JSON.stringify([{ root: host, project: "demo", url: ntfy.url, peers: "claude" }]));
  const env = { HOME: root, PATH: process.env.PATH, XDG_CONFIG_HOME: join(root, ".config"), XDG_DATA_HOME: join(root, "data"), TEMMO_STATE_DIR: join(root, "state") };
  const tasks = createFileBackend(taskStoreFile("demo", env));
  await tasks.add({ id: "t", title: "Build a high-risk team PR" });
  // The lane that built the PR recorded its link; no review or approval names the head yet.
  await tasks.update("t", { progress: { by: "claude#b1", text: "opened team/run7xx as #7" } });
  const calls = [];
  const land = {
    list: async () => [{ number: 7, title: "t", url: "u", branch: "team/run7xx", headSha: SHA, additions: 1, deletions: 1, checks: "success" }],
    merge: async (number, headSha, options = {}) => {
      calls.push({ number, headSha, operatorMerge: Boolean(options.operatorMerge), held: Boolean(options.hold) });
      if (options.operatorMerge) return { merged: true, number };
      await options.hold?.(`Merge #${number}? risk high: touches lib/land.ts`);
      throw new LandRefused(`#${number} is high risk and waits for the operator`);
    },
    startDeploy: async () => {},
    lastDeploy: async () => null,
  };
  const origin = "https://operator.example";
  const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, allowedOrigin: origin, auth, land });
  t.after(() => ui.close());
  const post = (body) => ui.handle(new Request(origin + "/api/land", {
    method: "POST", headers: { "x-test-login": "alice", origin, "content-type": "application/json" }, body: JSON.stringify(body),
  }), "land");
  return { tasks, calls, post };
}

test("a high-risk team/* PR found through its task's link asks the operator on that task, then merges on a Merge answer", async (t) => {
  const { tasks, calls, post } = await setup(t);
  assert.equal((await post({ number: 7, headSha: SHA })).status, 409);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: false, held: true });
  const asked = tasks.get("t");
  assert.equal(asked.status, "blocked");
  assert.equal(asked.question.text, "Merge #7? risk high: touches lib/land.ts");
  await tasks.update("t", { answer: { text: "Merge", by: "operator:alice" } });
  assert.equal((await post({ number: 7, headSha: SHA })).status, 201);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: true, held: false });
});
