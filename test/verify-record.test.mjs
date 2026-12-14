// The recorded verify on a PR (docs/harness2-v2.md step 2): request_pr and temmo land write the record for the head they push,
// the record's sha is the head, a new push replaces it, and a failing check is recorded as failing. Real git and the real
// harness CLI; gh is faked with the PR body held in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecord, parseRecord } from "../harness-core/verify.mjs";
import { execRun, finishBranch } from "../lib/land.ts";
import { pushSessionPr } from "../lib/sandbox-pr.ts";
import { writeVerifyRecord } from "../lib/verify-record.ts";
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
