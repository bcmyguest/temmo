// One task walked Build, Check, Review, Land and done by the code that does each step (the claim, the pattern run, the recorded
// verify, the forge's merge), read through GET /api/factory-home. No note is written by hand; gh is faked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { githubForge } from "../lib/forge.ts";
import { execRun } from "../lib/land.ts";
import { advanceRun, runStatus, startRun } from "../lib/pattern-runs.ts";
import { updateTask } from "../lib/surfaces/task-view.ts";
import { bookFor } from "../lib/task-now.ts";
import { openTasks } from "../lib/tasks.ts";
import { writeVerifyRecord } from "../lib/verify-record.ts";
import { factoryHomeApi } from "../web/server/factory-home-api.ts";
import { createFactorySteps } from "../web/server/factory-steps.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const URL_7 = "https://github.com/acme/demo/pull/7";
const MODELS = { claude: ["claude-haiku-5-5"], cursor: ["deepseek-v41-flash-1017-high"] };
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "task-walk-");
  startInFolder(home);
  const root = join(home, "repo");
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  const git = (...args) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  mkdirSync(root);
  git("init", "--quiet", "-b", "main");
  writeFileSync(join(root, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "--quiet", "-m", "base");
  writeFileSync(join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,cursor" }]));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: join(home, "state"), TEMMO_PEERS: "claude,cursor", TEMMO_PROJECT: "demo" }), HOME: home };
  return { env, cfg: loadConfig(env), root, head: git("rev-parse", "HEAD") };
}

test("one task shows Build, Check, Review, back to Build, Review, Land and done, with no hand-written note", async t => {
  const { env, cfg, root, head } = await setup(t);
  const tasks = openTasks("demo", env);
  const steps = createFactorySteps({ sweeping: () => true, list: async () => { throw new Error("no GitHub in this test"); } });
  const show = async () => {
    const response = factoryHomeApi(new Request("http://x/api/factory-home?project=demo"), { caller: () => {}, hosted: false, now: Date.now, started: () => true, steps, projects: new Map([["demo", { cfg, tasks }]]) });
    const task = (await response.json()).board.find(item => item.id === "t");
    return task && [task.step, task.doing, task.failure];
  };
  let sessions = 0;
  const start = async (_cfg, options) => ({ status: "started", session: `${options.harness}#${(++sessions).toString(16).padStart(16, "0")}`, detail: "ok" });
  const clock = { at: Date.now() - 3_600_000 };
  const now = () => (clock.at += 60_000);
  const { id } = await startRun(cfg, "fix-and-review", "add retry", env, { start, models: MODELS, now });
  const advance = event => { const run = runStatus(cfg, id); return advanceRun(cfg, id, event, { env, start, now, caller: run.sessions[run.active] }); };
  await advance("scope");
  const builder = runStatus(cfg, id).sessions.implementer;
  const [peer, session] = builder.split("#");
  const mine = args => updateTask({ ...cfg, peer, session }, { id: "t", ...args }, env);

  await mine({ create: true, title: "Add retry", status: "building", owner: builder });
  assert.deepEqual(await show(), ["build", "build started", undefined]);
  await mine({ now: "running the tests" });
  assert.deepEqual(await show(), ["build", "running the tests", undefined]);

  const seen = [];
  const gh = exit => async (file, argv, options) => {
    if (file !== "gh") return execRun(file, argv, options);
    if (argv[1] === "merge") { seen.push(await show()); return exit ? { status: 1, stdout: "", stderr: "Pull Request has merge conflicts" } : ok(); }
    if (argv[1] === "edit" || argv[1] === "view") seen.push(await show());
    return ok(argv[1] === "view" ? JSON.stringify({ body: "" }) : "");
  };
  const book = bookFor(tasks, { owner: builder }, "land");
  const before = process.env.HARNESS_VERIFY_CMD;
  t.after(() => { if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before; });
  const verify = command => { process.env.HARNESS_VERIFY_CMD = command; return writeVerifyRecord({ url: URL_7, cwd: root, run: gh(0), book }); };
  assert.equal((await verify("exit 3")).ok, false);
  assert.ok(seen.length && seen.every(([step, doing]) => step === "check" && doing === "verifying #7"), JSON.stringify(seen));
  assert.match((await show())[2], /^verify failed: /);
  assert.equal((await show())[0], "check");
  assert.equal((await verify("true")).ok, true);
  assert.deepEqual((await show())[0], "check");
  assert.equal((await show())[2], undefined);

  await advance("diff and test results");
  assert.deepEqual(await show(), ["review", "review started", undefined]);
  await advance("changes requested");
  assert.deepEqual(await show(), ["build", "changes requested", undefined]);
  await advance("diff and test results");
  assert.equal((await show())[0], "review");
  await advance("approved");
  assert.deepEqual(await show(), ["land", "approved", undefined]);

  const pr = { number: 7, headSha: head };
  seen.length = 0;
  await githubForge(gh(1), root, { book }).mergeNow(pr).catch(() => {});
  assert.deepEqual(seen, [["land", "merging #7", undefined]]);
  assert.match((await show())[2], /^merge refused: .*conflict/);
  await githubForge(gh(0), root, { book }).mergeNow(pr);
  assert.deepEqual(await show(), ["land", "merged #7", undefined]);

  await tasks.update("t", { status: "done" });
  assert.equal(await show(), undefined);
  assert.equal(tasks.get("t").now, undefined);
  assert.deepEqual(tasks.get("t").progress, [], "no activity in the history");
});
