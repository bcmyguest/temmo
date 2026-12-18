// The recorded verify on a PR (docs/harness2-v2.md step 2): request_pr and temmo land write the record for the head they push,
// the record's sha is the head, a new push replaces it, and a failing check is recorded as failing. Real git and the real
// harness CLI; gh is faked with the PR body held in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecord, parseRecord } from "../harness-core/verify.mjs";
import { execRun, finishBranch } from "../lib/land.ts";
import { pushSessionPr } from "../lib/sandbox-pr.ts";
import { HERMETIC_LINE, NO_DECLARED_CHECKS, rerecordStaleVerifies, verifyAt, verifyEnv, writeVerifyRecord } from "../lib/verify-record.ts";
import { createFileBackend } from "../lib/tasks.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PR_URL = "https://github.com/acme/demo/pull/189";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "temmo-verify-record-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, work], { stdio: "ignore" });
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", "a.txt");
  sh(work, "commit", "--quiet", "-m", "base");
  sh(work, "push", "--quiet", "origin", "HEAD:main");
  sh(work, "checkout", "--quiet", "-b", "feat/x");
  return { work, head: () => sh(work, "rev-parse", "HEAD") };
}

// gh answers from state.body; git push and the GitHub remote are faked; everything else runs for real.
function fakeHost({ body = "", open = [] } = {}) {
  const state = { body, edits: 0, creates: 0, pushes: 0 };
  const run = async (file, argv, options = {}) => {
    if (file === "git" && argv[0] === "push") { state.pushes += 1; return ok(); }
    if (file === "git" && argv[0] === "remote") return ok("https://github.com/acme/demo.git\n");
    if (file === "gh") {
      if (argv[1] === "list") return ok(JSON.stringify(open));
      if (argv[1] === "create") {
        state.creates += 1;
        const i = argv.indexOf("--body");
        if (i >= 0) state.body = argv[i + 1];
        return ok(`${PR_URL}\n`);
      }
      if (argv[1] === "view") return ok(JSON.stringify({ body: state.body }));
      if (argv[1] === "edit") {
        const i = argv.indexOf("--body-file");
        state.body = i >= 0 ? readFileSync(argv[i + 1], "utf8") : argv[argv.indexOf("--body") + 1];
        state.edits += 1;
        return ok();
      }
      return ok();
    }
    return execRun(file, argv, options);
  };
  return { run, state };
}

// The harness checks run through HARNESS_VERIFY_CMD (verify.mjs); the CLI inherits it from process.env.
async function withChecks(cmd, fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = cmd;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before;
  }
}

test("writeVerifyRecord records a passing verify at the head and keeps the PR body", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost({ body: "Ships the widget.\n" });
  const sha = head();
  const result = await withChecks("echo checks-pass", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.deepEqual(result, { ok: true, sha, exitCode: 0 });
  assert.ok(state.body.startsWith("Ships the widget."), state.body);
  assert.deepEqual(checkRecord(state.body, sha), { ok: true, reason: `recorded verify passed at ${sha}` });
  assert.match(state.body, /checks-pass/);
});

test("writeVerifyRecord records a failing check as failing, not hidden", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost();
  const result = await withChecks("echo boom; exit 3", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 3);
  assert.equal(parseRecord(state.body).exitCode, 3);
  assert.equal(checkRecord(state.body, head()).ok, false);
});

test("a new push replaces the record, and the old sha no longer passes", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost();
  const first = head();
  await withChecks("echo checks-pass", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", "b.txt");
  sh(work, "commit", "--quiet", "-m", "add b");
  const second = head();
  const result = await withChecks("echo checks-pass", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.sha, second);
  assert.equal(state.body.split("harness-verify:start").length, 2, "one record, replaced");
  assert.equal(checkRecord(state.body, first).ok, false);
  assert.equal(checkRecord(state.body, second).ok, true);
});

test("writeVerifyRecord runs the checks without the operator's git config", async (t) => {
  const { work, head } = repo(t);
  const home = mkdtempSync(join(tmpdir(), "temmo-verify-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, ".gitconfig"), "[push]\n\tpushOption = ci.skip\n");
  const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
  process.env.HOME = home;
  delete process.env.GIT_CONFIG_GLOBAL;
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  assert.equal(sh(work, "config", "--get", "push.pushOption"), "ci.skip", "the operator config is in effect outside verify");
  const { run } = fakeHost();
  const result = await withChecks("git push --quiet origin HEAD:refs/heads/probe", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.deepEqual(result, { ok: true, sha: head(), exitCode: 0 });
});

test("writeVerifyRecord refuses an uncommitted tree and leaves the PR body alone", async (t) => {
  const { work } = repo(t);
  const { run, state } = fakeHost({ body: "keep me" });
  writeFileSync(join(work, "dirty.txt"), "x\n");
  const result = await withChecks("echo checks-pass", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.ok, false);
  assert.match(result.error, /uncommitted changes/);
  assert.equal(state.body, "keep me");
  assert.equal(state.edits, 0);
});

test("request_pr writes the record for the head it pushes, after the PR body edit", async (t) => {
  const { work, head } = repo(t);
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", "b.txt");
  sh(work, "commit", "--quiet", "-m", "add b");
  const { run, state } = fakeHost();
  const opened = await withChecks("echo checks-pass", () => pushSessionPr({ cwd: work, note: "npm test: 12 pass", run }));
  assert.equal(opened.url, PR_URL);
  assert.equal(opened.verify.ok, true);
  assert.equal(opened.verify.sha, head());
  assert.match(state.body, /npm test: 12 pass/, "the note stays in the body");
  assert.equal(checkRecord(state.body, head()).ok, true);
});

test("request_pr reports a failing verify on the result instead of hiding it", async (t) => {
  const { work } = repo(t);
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", "b.txt");
  sh(work, "commit", "--quiet", "-m", "add b");
  const { run, state } = fakeHost();
  const opened = await withChecks("echo nope; exit 1", () => pushSessionPr({ cwd: work, note: "proof", run }));
  assert.equal(opened.url, PR_URL, "the PR still opens");
  assert.equal(opened.verify.ok, false);
  assert.equal(opened.verify.exitCode, 1);
  assert.equal(parseRecord(state.body).exitCode, 1);
});

test("temmo land writes the record on the branch head before it returns the PR", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost();
  const tasks = createFileBackend(join(tempDirFor(t), "demo.json"));
  const result = await withChecks("echo checks-pass", () => finishBranch("feat/x", { run, cwd: work, landing: "pr", proof: "npm test: 12 pass", tasks }));
  assert.equal(result.landing, "pr");
  assert.equal(result.created, true);
  assert.equal(result.verify.ok, true);
  assert.equal(checkRecord(state.body, head()).ok, true);
});

test("temmo land on an open PR refreshes its record without creating another PR", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost({ open: [{ url: PR_URL }], body: "old\n" });
  const tasks = createFileBackend(join(tempDirFor(t), "demo.json"));
  const result = await withChecks("echo checks-pass", () => finishBranch("feat/x", { run, cwd: work, landing: "pr", proof: "p", tasks }));
  assert.equal(result.created, false);
  assert.equal(state.creates, 0);
  assert.equal(checkRecord(state.body, head()).ok, true);
});

function tempDirFor(t) {
  const dir = mkdtempSync(join(tmpdir(), "temmo-verify-tasks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the recorded-verify guard is on when the variable is unset and off only for false", () => {
  const wf = readFileSync(join(ROOT, ".github/workflows/recorded-verify.yml"), "utf8");
  const guard = wf.split("\n").map((l) => l.trim()).find((l) => l.startsWith('if [ "$REQUIRED" = false ]'));
  assert.ok(guard, "guard line present");
  const run = (value) => {
    const env = { ...process.env };
    delete env.REQUIRED;
    if (value !== undefined) env.REQUIRED = value;
    return spawnSync("sh", ["-c", guard], { encoding: "utf8", env });
  };
  const unset = run(undefined);
  assert.equal(unset.status, 0);
  assert.equal(unset.stdout, "", "unset does not turn the check off");
  assert.equal(run("").stdout, "", "an empty variable is on");
  assert.equal(run("true").stdout, "", "true is on");
  assert.match(run("false").stdout, /recorded-verify: off/);
});

// The runner's verify tree as it was: a worktree of a checkout whose node_modules sits only in the main checkout, so a
// check that spawns node_modules/.bin/<tool> by path (test/tla-tie.test.mjs and danger) failed with ENOENT.
function npmRepo(t) {
  const { work, head } = repo(t);
  writeFileSync(join(work, ".gitignore"), "node_modules\n");
  writeFileSync(join(work, "package.json"), "{}\n");
  writeFileSync(join(work, "package-lock.json"), "{\"lockfileVersion\":3}\n");
  sh(work, "add", "-A");
  sh(work, "commit", "--quiet", "-m", "deps");
  mkdirSync(join(work, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(work, "node_modules", ".bin", "tool"), "#!/bin/sh\necho tool-ran\n");
  chmodSync(join(work, "node_modules", ".bin", "tool"), 0o755);
  return { work, head };
}
const TOOL_CHECK = "./node_modules/.bin/tool && env";

test("a worktree without node_modules verifies with the main checkout's, and is left as it was", async (t) => {
  const { work, head } = npmRepo(t);
  const { run, state } = fakeHost();
  const result = await withChecks(TOOL_CHECK, () => verifyAt(PR_URL, work, head(), run));
  assert.deepEqual(result, { ok: true, sha: head(), exitCode: 0 }, state.body);
  assert.match(state.body, /tool-ran/);
  assert.ok(state.body.includes(HERMETIC_LINE), "the record says it ran in the hermetic env");
  assert.equal(sh(work, "worktree", "list").split("\n").length, 1, "the temp worktree is removed");
});

test("a worktree keeps no node_modules link after its verify", async (t) => {
  const { work, head } = npmRepo(t);
  const tree = join(mkdtempSync(join(tmpdir(), "temmo-verify-tree-")), "tree");
  t.after(() => rmSync(dirname(tree), { recursive: true, force: true }));
  sh(work, "worktree", "add", "--quiet", "--detach", tree, head());
  const { run } = fakeHost();
  const result = await withChecks(TOOL_CHECK, () => writeVerifyRecord({ url: PR_URL, cwd: tree, run }));
  assert.equal(result.ok, true);
  assert.throws(() => lstatSync(join(tree, "node_modules")), /ENOENT/);
});

test("a worktree whose lockfile differs from the main checkout's gets npm ci, not the stale link", async (t) => {
  const { work } = npmRepo(t);
  writeFileSync(join(work, "package-lock.json"), "{\"lockfileVersion\":3,\"new\":1}\n");
  sh(work, "commit", "--quiet", "-am", "new dep");
  const host = fakeHost();
  const calls = [];
  const run = async (file, argv, options = {}) => {
    if (file !== "npm") return host.run(file, argv, options);
    calls.push({ argv, cwd: options.cwd, home: options.env.HOME });
    mkdirSync(join(options.cwd, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(options.cwd, "node_modules", ".bin", "tool"), "#!/bin/sh\necho installed-tool\n");
    chmodSync(join(options.cwd, "node_modules", ".bin", "tool"), 0o755);
    return ok();
  };
  sh(work, "checkout", "--quiet", "HEAD~1");
  const result = await withChecks(TOOL_CHECK, () => verifyAt(PR_URL, work, "feat/x", run));
  assert.equal(result.ok, true, host.state.body);
  assert.deepEqual(calls.map((c) => c.argv), [["ci", "--no-audit", "--no-fund"]]);
  assert.notEqual(calls[0].home, process.env.HOME, "npm ci runs under the scratch HOME");
  assert.match(host.state.body, /installed-tool/);
});

test("the checks run without the runner's env: scratch HOME and config, no TEMMO_* and Postgres skipped", async (t) => {
  const { work } = repo(t);
  const saved = { TEMMO_ALLOW_HOST_AGENT: process.env.TEMMO_ALLOW_HOST_AGENT, TEMMO_PG_PORT: process.env.TEMMO_PG_PORT, GH_TOKEN: process.env.GH_TOKEN };
  Object.assign(process.env, { TEMMO_ALLOW_HOST_AGENT: "1", TEMMO_PG_PORT: "5432", GH_TOKEN: "secret-token" });
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const { run, state } = fakeHost();
  const result = await withChecks("env", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.ok, true);
  const env = Object.fromEntries(state.body.split("\n").filter((l) => /^[A-Za-z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  assert.equal(env.TEMMO_ALLOW_HOST_AGENT, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.TEMMO_PG_PORT, "1");
  assert.equal(env.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.notEqual(env.HOME, process.env.HOME);
  assert.equal(env.XDG_CONFIG_HOME, join(env.HOME, ".config"));
  assert.equal(existsSync(env.HOME), false, "the scratch HOME is removed after the run");
});

test("after deploy, a team PR whose record failed in the old env is re-recorded once; others are left alone", async (t) => {
  const { work, head } = repo(t);
  const sha = head();
  const failed = (extra = "") => `<!-- harness-verify:start -->\n### Recorded verify\n\n- sha: \`${sha}\`\n- exit: 1\n- command: \`prek\`\n${extra}\`\`\`\nboom\n\`\`\`\n<!-- harness-verify:end -->`;
  const prs = [
    { number: 1, url: PR_URL, headRefName: "team/run--a", headRefOid: sha, body: failed() },
    { number: 2, url: "u2", headRefName: "team/run--b", headRefOid: sha, body: failed(`${HERMETIC_LINE}\n`) },
    { number: 3, url: "u3", headRefName: "feat/x", headRefOid: sha, body: failed() },
    { number: 4, url: "u4", headRefName: "team/run--c", headRefOid: "0".repeat(40), body: failed() },
  ];
  const host = fakeHost({ body: prs[0].body });
  const fetched = [];
  const run = async (file, argv, options = {}) => {
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify(prs));
    if (file === "git" && argv[0] === "fetch") { fetched.push(argv.at(-1)); return ok(); }
    return host.run(file, argv, options);
  };
  const lines = await withChecks("echo checks-pass", () => rerecordStaleVerifies({ cwd: work, run }));
  assert.deepEqual(fetched, ["+refs/pull/1/head:refs/temmo/verify/1"]);
  assert.deepEqual(lines, [`re-recorded verify on #1 at ${sha.slice(0, 12)}: passed`]);
  assert.equal(checkRecord(host.state.body, sha).ok, true);
  assert.ok(host.state.body.includes(HERMETIC_LINE));
});

test("the scratch HOME keeps mise shims working: its dirs stay under the real HOME and the runner's node goes first", () => {
  const env = verifyEnv("/scratch", { HOME: "/home/op", PATH: "/home/op/.local/share/mise/shims:/usr/bin", MISE_SECRET: "x" });
  assert.equal(env.HOME, "/scratch");
  assert.equal(env.MISE_DATA_DIR, "/home/op/.local/share/mise");
  assert.equal(env.MISE_CONFIG_DIR, "/home/op/.config/mise");
  assert.equal(env.MISE_STATE_DIR, "/home/op/.local/state/mise");
  assert.equal(env.MISE_CACHE_DIR, "/home/op/.cache/mise");
  assert.equal(env.PATH, `${dirname(process.execPath)}:/home/op/.local/share/mise/shims:/usr/bin`);
  assert.equal(env.MISE_SECRET, undefined);
});

test("a failing record from the v1 hermetic env, which broke mise shims, is re-recorded too", async (t) => {
  const { work, head } = repo(t);
  const sha = head();
  const v1 = "- env: hermetic (scratch HOME and config, no operator git config, Postgres tests skipped)";
  const body = `<!-- harness-verify:start -->\n- sha: \`${sha}\`\n- exit: 1\n- command: \`prek\`\n${v1}\n<!-- harness-verify:end -->`;
  const host = fakeHost({ body });
  const run = async (file, argv, options = {}) => {
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify([{ number: 9, url: PR_URL, headRefName: "team/r--a", headRefOid: sha, body }]));
    if (file === "git" && argv[0] === "fetch") return ok();
    return host.run(file, argv, options);
  };
  const lines = await withChecks("echo checks-pass", () => rerecordStaleVerifies({ cwd: work, run }));
  assert.deepEqual(lines, [`re-recorded verify on #9 at ${sha.slice(0, 12)}: passed`]);
  assert.ok(host.state.body.includes(HERMETIC_LINE));
});

// jev-debugger #31: a repo with no prek config recorded `prek` exit 2 on every PR, and the author was told to fix it.
async function withoutChecksVar(fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  delete process.env.HARNESS_VERIFY_CMD;
  try { return await fn(); } finally { if (before !== undefined) process.env.HARNESS_VERIFY_CMD = before; }
}

test("a repo that declares no checks gets no record, and an earlier failing one is removed", async (t) => {
  const { work, head } = repo(t);
  const failing = "Ships the widget.\n\n<!-- harness-verify:start -->\n### Recorded verify\n\n- sha: `" + head() + "`\n- exit: 2\n<!-- harness-verify:end -->\n";
  const { run, state } = fakeHost({ body: failing });
  const result = await withoutChecksVar(() => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.deepEqual(result, { ok: true, sha: head(), skipped: NO_DECLARED_CHECKS });
  assert.equal(state.body, "Ships the widget.\n");
  assert.equal(await withoutChecksVar(() => writeVerifyRecord({ url: PR_URL, cwd: work, run })).then((r) => r.ok), true);
  assert.equal(state.edits, 1, "a body without a record is left alone");
});

test("a repo with a .pre-commit-config.yaml still runs its declared checks", async (t) => {
  const { work } = repo(t);
  writeFileSync(join(work, ".pre-commit-config.yaml"), "repos: []\n");
  sh(work, "add", "-A");
  sh(work, "commit", "--quiet", "-m", "hooks");
  const { run } = fakeHost();
  const result = await withoutChecksVar(() => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.skipped, undefined, JSON.stringify(result));
});
