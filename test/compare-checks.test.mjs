// The checks of an attempt (lib/check-sandbox.ts, lib/attempt-checks.ts, web/server/compare-checks.ts): what reaches the
// sandbox, what a result may be called, and that every sandbox made is deleted, and no other.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readChecks, saveCheckCommands, suggestedChecks, sweepChecks, writeChecks } from "../lib/attempt-checks.ts";
import { checkPolicy, deleteCheckSandbox, runChecks } from "../lib/check-sandbox.ts";
import { builderPolicy, PACKAGE_HOSTS } from "../lib/builder/policy.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { pidAlive } from "../lib/store.ts";
import { createChecks } from "../web/server/compare-checks.ts";
import { saveWorkOf } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
const THREAD = "th_00000000000000cc";
const TOKEN = "operator-bus-token-7c1f";

/** A repo with one attempt's commit, and a fake gateway whose calls are logged. */
function world(t, files = { "a.js": "two\n" }) {
  const dir = tempDir(t, "temmo-compare-checks-");
  const root = join(dir, "repo");
  const home = join(dir, "home");
  for (const path of [root, home, join(home, ".claude"), join(home, ".codex"), join(dir, "bin")]) mkdirSync(path, { recursive: true });
  // Logins as the host has them: none may leave it.
  writeFileSync(join(home, ".claude", ".credentials.json"), '{"claude":"login-secret-1"}');
  writeFileSync(join(home, ".codex", "auth.json"), '{"codex":"login-secret-2"}');
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.js"), "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const label = "1".repeat(16);
  const commit = saveWorkOf({ root, cwd: join(dir, "wt-1"), label, base, files });
  git("branch", "somebody-else", base);
  const openshell = join(dir, "bin", "openshell");
  writeFileSync(openshell, `#!/bin/sh\nexec '${process.execPath}' '${FAKE}' "$@"\n`);
  chmodSync(openshell, 0o755);
  const log = join(dir, "calls.log");
  const state = join(dir, "openshell.json");
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_STATE_DIR: join(dir, "state"), TEMMO_OPENSHELL_BIN: openshell, GITHUB_TOKEN: "ghp_" + "a1".repeat(18), TEMMO_TOKEN: TOKEN,
    TEMMO_BUILDER_NODE: "none", TEMMO_BUILDER_GIT: "none", TEMMO_BUILDER_GIT_CORE: "none", TEMMO_BUILDER_ONCEBITTEN: "none",
    FAKE_OPENSHELL_STATE: state, FAKE_OPENSHELL_LOG: log,
  };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const boxes = () => (existsSync(state) ? JSON.parse(readFileSync(state, "utf8")).sandboxes : []);
  const addBox = (box) => writeFileSync(state, JSON.stringify({ sandboxes: [...boxes(), box] }));
  const seen = [];
  const job = (commands, more = {}) => runChecks({ openshell, env, project: "p", root, commit, commands, seeds: [TOKEN], onBox: (name) => seen.push(name), onRun: () => {}, log: () => {}, ...more });
  return { dir, root, base, commit, label, env, openshell, calls, boxes, addBox, job, seen, files: join(dir, "sandboxes") };
}
const labels = (project, owner, kind = "check") => ({ "temmo.managed": "true", "temmo.project": project, "temmo.kind": kind, "temmo.owner": owner });

test("the sandbox gets the attempt's commit and nothing of the operator's", async (t) => {
  const { job, commit, calls, boxes, seen } = world(t);
  const [head, branches, clean, who, env] = await job(["git rev-parse HEAD", "git branch -a --format='%(refname)'", "git status --porcelain", "git config user.email", "ls -A \"$HOME\""]);
  assert.equal(head.output, commit);
  // The clone's own branch and where it came from; no other branch of the project, so no other attempt's work.
  assert.doesNotMatch(branches.output, /somebody-else|main/);
  assert.deepEqual([clean.output, who.result, env.output], ["", "failed", ""]);
  const uploads = calls().filter((call) => call[1] === "upload").map((call) => call[3]);
  assert.ok(uploads.some((file) => file.endsWith("attempt.bundle")));
  assert.ok(uploads.every((file) => /attempt\.bundle$|\/tools\/?$|\.toolchain$/.test(file)), uploads.join("\n"));
  const text = JSON.stringify(calls());
  for (const secret of [TOKEN, "ghp_", "login-secret", "credentials", "auth.json", "TEMMO_TOKEN"]) assert.ok(!text.includes(secret), secret);
  const given = new Set(calls().flatMap((call) => call.flatMap((arg, i) => (arg === "--env" ? [call[i + 1].split("=")[0]] : []))));
  assert.deepEqual([...given].sort(), ["CHROME_PATH", "CI", "GIT_EXEC_PATH", "HOME", "LD_LIBRARY_PATH", "PATH", "TMPDIR", "XDG_CONFIG_HOME"]);
  assert.deepEqual(boxes(), []);
  assert.equal(seen.length, 2);
  assert.match(seen[0], /^c-[0-9a-f]{12}$/);
  assert.equal(seen[1], "");
});

test("its network reaches package registries only, read only, and its files are as closed as an agent's", () => {
  const own = checkPolicy();
  const agent = builderPolicy({ harness: "claude", binaries: ["/x"], packages: true, userHosts: [] });
  assert.deepEqual(own.filesystem_policy, agent.filesystem_policy);
  assert.deepEqual(own.landlock, agent.landlock);
  assert.deepEqual(Object.keys(own.network_policies), ["packages"]);
  assert.deepEqual(own.network_policies.packages.endpoints.map((item) => item.host), PACKAGE_HOSTS);
  assert.ok(own.network_policies.packages.endpoints.every((item) => item.access === "read-only"));
  assert.deepEqual(own.network_policies.packages.binaries, agent.network_policies.packages.binaries);
});

test("only exit code 0 passes, and what could not run is never called failed", async (t) => {
  const { job } = world(t);
  const runs = await job(["true", "echo broken; exit 3", "no-such-tool-x", "sleep 30", "echo after"], { limits: { commandMs: 1000 } });
  assert.deepEqual(runs.map((run) => [run.result, run.code]), [["passed", 0], ["failed", 3], ["could-not-run", 127], ["timed-out", 124], ["passed", 0]]);
  assert.equal(runs[1].output, "broken");
  assert.match(runs[2].reason, /no-such-tool-x/);
  assert.equal(runs[3].reason, "Stopped after 1 seconds");
});

test("a stopped command takes its children with it", async (t) => {
  const { job, dir } = world(t);
  const pid = join(dir, "pid");
  const [run, next] = await job([`echo begun; sleep 60 & echo $! > ${pid}; wait`, "true"], { limits: { commandMs: 1000 } });
  assert.deepEqual([run.result, run.output, next.result], ["timed-out", "begun", "passed"]);
  assert.ok(run.ms < 20_000, "a child that holds the output does not hold the check");
  await until(() => !pidAlive(Number(readFileSync(pid, "utf8"))));
});

test("a gateway that fails says could not run, and the sandbox is still deleted", async (t) => {
  const { job, boxes, dir } = world(t);
  // The CLI answers 0 without running anything, as a broken one might.
  const wrapper = join(dir, "bin", "broken");
  writeFileSync(wrapper, `#!/bin/sh\ncase "$*" in *--kill-after*) echo "connect error"; exit 0;; esac\nexec '${join(dir, "bin", "openshell")}' "$@"\n`);
  chmodSync(wrapper, 0o755);
  const [run] = await job(["true"], { openshell: wrapper });
  assert.deepEqual([run.result, run.reason], ["could-not-run", "connect error"]);
  assert.deepEqual(boxes(), []);
  await assert.rejects(job(["true"], { commit: "f".repeat(40) }), /failed/);
  assert.deepEqual(boxes(), []);
});

test("output is capped, plain and masked", async (t) => {
  const { job } = world(t, { "print.sh": `i=0; while [ $i -lt 20000 ]; do echo "line $i"; i=$((i+1)); done; printf '\\033[31mred\\033[0m ${TOKEN} ghp_${"b2".repeat(18)}\\n'` });
  const [run] = await job(["sh print.sh"]);
  assert.ok(run.output.length < 17_000);
  assert.match(run.output, /^\[earlier output left out\]\n/);
  assert.match(run.output, /line 19999\nred \[redacted\] \[redacted\]$/);
});

test("only the check sandbox this project made under that name is deleted", async (t) => {
  const { env, openshell, addBox, boxes } = world(t);
  const remove = (name) => deleteCheckSandbox({ openshell, env, project: "p", name, log: () => {} });
  addBox({ name: "c-theirs", phase: "Ready", labels: labels("other", "c-theirs") });
  addBox({ name: "s-session", phase: "Ready", labels: labels("p", "s-session", "session") });
  addBox({ name: "c-twin", phase: "Ready", labels: labels("p", "c-mine") });
  addBox({ name: "c-mine", phase: "Ready", labels: labels("p", "c-mine") });
  for (const name of ["c-theirs", "s-session", "c-mine"]) await remove(name);
  assert.deepEqual(boxes().map((box) => box.name), ["c-theirs", "s-session", "c-twin"]);
});

/** The service over the same world, with one finished attempt on record. */
function service(t, more = {}) {
  const made = world(t);
  const cfg = { stateDir: made.env.TEMMO_STATE_DIR, project: "p" };
  writeOwned(cfg, { v: 1, address: "claude#" + made.label, peer: "claude", harness: "claude", label: made.label, session: made.label, project: "p", cwd: join(made.dir, "wt-1"), attempt: { of: THREAD, n: 1 }, place: "openshell", status: "idle", approvals: [] });
  const project = { cfg };
  const comparison = { thread: THREAD, base: made.base, attempts: [{ n: 1, harness: "claude", name: "Claude", branch: "compare/x-1", state: "started" }] };
  const start = () => createChecks({ env: made.env, now: Date.now, hosted: false, rootOf: () => made.root, checkGateway: async () => null, checkPollMs: 20, ...more });
  const row = () => readChecks(cfg, THREAD)[0];
  return { ...made, cfg, project, comparison, start, row };
}

test("nothing runs before the operator saves, then once per commit, and a changed list is told apart", async (t) => {
  const { start, project, comparison, row, calls, commit, cfg } = service(t);
  const checks = start();
  await checks.run(project, comparison, [1]);
  assert.equal(row(), undefined);
  assert.equal(calls().length, 0);
  checks.save(project, [" echo one ", "", "false"]);
  await checks.run(project, comparison, [1]);
  await until(() => row().state === "done", 20_000);
  const first = row();
  assert.deepEqual([first.commit, first.commands, first.runs.map((run) => run.result), first.box], [commit, ["echo one", "false"], ["passed", "failed"], undefined]);
  assert.equal(checks.state(project, THREAD, 1), false);
  const made = () => calls().filter((call) => call[1] === "create").length;
  await checks.run(project, comparison, [1]);
  assert.equal(made(), 1);
  checks.save(project, ["true"]);
  await checks.run(project, comparison, [1]);
  assert.equal(made(), 1, "a changed list keeps the older results until the operator asks");
  assert.deepEqual((await checks.view(project, comparison)).attempts[0].commands, ["echo one", "false"]);
  await checks.run(project, comparison, [1], true);
  await until(() => row().state === "done" && row().runs[0]?.command === "true", 20_000);
  assert.equal(checks.state(project, THREAD, 1), "passed");
  sweepChecks(cfg, () => false);
  assert.equal(row(), undefined);
});

test("a full sandbox limit is waited for and shown", async (t) => {
  const { start, project, comparison, row, addBox, boxes, env } = service(t);
  for (let i = 0; i < 6; i++) addBox({ name: "s-" + i, phase: "Ready", labels: labels("other", "s-" + i, "session") });
  const checks = start();
  checks.save(project, ["true"]);
  await checks.run(project, comparison, [1]);
  await until(() => row().state === "waiting", 20_000);
  assert.equal(checks.state(project, THREAD, 1), true);
  writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: boxes().slice(1) }));
  await until(() => row().state === "done", 20_000);
  assert.equal(row().runs[0].result, "passed");
  assert.equal(boxes().length, 5);
});

test("no gateway means could not run, with its reason and no sandbox", async (t) => {
  const { start, project, comparison, row, calls } = service(t, { checkGateway: async () => ({ reason: "No active gateway", lead: "To connect it, run", command: "openshell gateway add" }) });
  const checks = start();
  checks.save(project, ["true"]);
  await checks.run(project, comparison, [1]);
  await until(() => row().state === "done", 20_000);
  assert.equal(row().reason, "No active gateway. To connect it, run: openshell gateway add");
  assert.equal(calls().filter((call) => call[1] === "create").length, 0);
});

test("a server that died leaves no sandbox behind, and never takes another project's", async (t) => {
  const { start, cfg, addBox, boxes, row, dir, commit } = service(t);
  const dead = spawn(process.execPath, ["-e", ""]);
  const by = `${dead.pid}:1`;
  await once(dead, "exit");
  addBox({ name: "c-left", phase: "Ready", labels: labels("p", "c-left") });
  addBox({ name: "c-theirs", phase: "Ready", labels: labels("other", "c-theirs") });
  const stored = (n, box) => ({ n, commit, commands: ["true"], state: "running", at: 1, runs: [], box });
  writeChecks(cfg, THREAD, stored(1, "c-left"));
  writeChecks(cfg, THREAD, stored(2, "c-theirs"));
  const file = join(cfg.stateDir, "p", "comparison-checks", THREAD + ".json");
  const text = readFileSync(file, "utf8");
  start();
  // Rows this very process is running are not touched by a second service in it.
  await until(() => true, 1000);
  assert.equal(boxes().length, 2);
  writeFileSync(file, text.replaceAll(/"by":\s*"[^"]+"/g, `"by":"${by}"`));
  start();
  await until(() => readChecks(cfg, THREAD).every((item) => item.state === "done"), 20_000);
  assert.deepEqual(boxes().map((box) => box.name), ["c-theirs"]);
  assert.equal(row().reason, "Temmo restarted while they ran");
  assert.ok(existsSync(dirname(file)) && readdirSync(dir).length > 0);
});

test("a session without a sandbox is not checked while it has edits no commit holds", async (t) => {
  const { start, project, comparison, row, cfg, dir, calls } = service(t);
  const cwd = join(dir, "wt-1");
  writeOwned(cfg, { v: 1, address: "claude#" + "1".repeat(16), peer: "claude", harness: "claude", label: "1".repeat(16), session: "1".repeat(16), project: "p", cwd, attempt: { of: THREAD, n: 1 }, place: "worktree", status: "idle", approvals: [] });
  writeFileSync(join(cwd, "a.js"), "loose\n");
  const checks = start();
  checks.save(project, ["true"]);
  await checks.run(project, comparison, [1]);
  assert.match(row().reason, /in no commit/);
  assert.equal(calls().filter((call) => call[1] === "create").length, 0);
});

test("the form offers a package's own scripts, and refuses what is no list of commands", (t) => {
  const pkg = JSON.stringify({ scripts: { test: "node --test", lint: "oxlint", build: "x", typecheck: 1 } });
  assert.deepEqual(suggestedChecks(pkg, true), ["npm ci", "npm run lint", "npm test"]);
  assert.deepEqual(suggestedChecks('{"scripts":{"build":"x"}}', true), []);
  assert.deepEqual(suggestedChecks("{", false), []);
  const cfg = { stateDir: tempDir(t, "temmo-check-form-"), project: "p" };
  assert.throws(() => saveCheckCommands(cfg, "npm test"), /not a list/);
  assert.throws(() => saveCheckCommands(cfg, ["a\nb"]), /one command per line/);
  assert.throws(() => saveCheckCommands(cfg, Array(11).fill("true")), /at most 10/);
  assert.throws(() => saveCheckCommands(cfg, ["x".repeat(301)]), /300 characters/);
});
