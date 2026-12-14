// The recorded verify for a PR head push (lib/pr-head.ts): it names the pushed commit, not the checkout's HEAD; it runs
// with the modules' node_modules; requestLand returns it; an open PR gets one run. Real git and the real harness CLI;
// gh is faked with the PR body held in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRecord } from "../harness-core/verify.mjs";
import { execRun, requestLand, requestLandRecorded } from "../lib/land.ts";
import { pushSessionPr } from "../lib/sandbox-pr.ts";
import { pushPrHead } from "../lib/pr-head.ts";

const PR_URL = "https://github.com/acme/demo/pull/189";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// base on main with .gitignore (node_modules), feat/x one commit ahead; cwd is left on main, so HEAD is not the head.
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "pr-head-verify-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, work], { stdio: "ignore" });
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  writeFileSync(join(work, ".gitignore"), "node_modules\n");
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", "-A");
  sh(work, "commit", "--quiet", "-m", "base");
  sh(work, "push", "--quiet", "origin", "HEAD:main");
  sh(work, "checkout", "--quiet", "-b", "feat/x");
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", "b.txt");
  sh(work, "commit", "--quiet", "-m", "add b");
  const head = sh(work, "rev-parse", "feat/x");
  sh(work, "checkout", "--quiet", "main");
  return { root, work, head };
}

// gh answers from state.body; git push is faked; everything else runs for real.
function fakeHost({ body = "", open = [] } = {}) {
  const state = { body, edits: 0, creates: 0, pushes: 0 };
  const run = async (file, argv, options = {}) => {
    if (file === "git" && argv[0] === "push") { state.pushes += 1; return ok(); }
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

async function withChecks(cmd, fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = cmd;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before;
  }
}

test("the record names the pushed commit, not the checkout's HEAD", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost();
  const result = await withChecks("echo checks-pass", () => pushPrHead({ run, cwd: work, from: "refs/heads/feat/x", to: "feat/x", open: async () => ({ url: PR_URL }) }));
  assert.equal(result.verify.ok, true, JSON.stringify(result.verify));
  assert.equal(result.verify.sha, head);
  assert.equal(sh(work, "rev-parse", "HEAD") === head, false, "the checkout stays on main");
  assert.equal(checkRecord(state.body, head).ok, true);
});

test("the checks run with the modules' node_modules, and fail without them", async (t) => {
  const { work, root } = repo(t);
  mkdirSync(join(work, "node_modules"));
  writeFileSync(join(work, "node_modules", "marker"), "x\n");
  const cmd = "test -f node_modules/marker && echo checks-pass";
  const { run } = fakeHost();
  const linked = await withChecks(cmd, () => pushPrHead({ run, cwd: work, from: "refs/heads/feat/x", to: "feat/x", modules: work, open: async () => ({ url: PR_URL }) }));
  assert.equal(linked.verify.ok, true, JSON.stringify(linked.verify));
  const bare = await withChecks(cmd, () => pushPrHead({ run, cwd: work, from: "refs/heads/feat/x", to: "feat/x", modules: root, open: async () => ({ url: PR_URL }) }));
  assert.equal(bare.verify.ok, false);
});

test("requestLand returns the record for the head it pushed", async (t) => {
  const { work, head } = repo(t);
  const { run, state } = fakeHost();
  const opened = await withChecks("echo checks-pass", () => requestLandRecorded("feat/x", { run, cwd: work }));
  assert.equal(opened.url, PR_URL);
  assert.equal(opened.verify.ok, true);
  const plain = await withChecks("echo checks-pass", () => requestLand("feat/x", { run, cwd: work }));
  assert.equal("verify" in plain, false, "requestLand keeps its shape");
  assert.equal(opened.verify.sha, head);
  assert.equal(checkRecord(state.body, head).ok, true);
});

test("request_pr on an open PR runs the checks once and keeps the record after its body edit", async (t) => {
  const { work, root, head } = repo(t);
  const runs = join(root, "runs.txt");
  const { run, state } = fakeHost({ open: [{ url: PR_URL }] });
  sh(work, "checkout", "--quiet", "feat/x");
  const opened = await withChecks(`echo run >> ${runs}; echo checks-pass`, () => pushSessionPr({ cwd: work, note: "npm test: 12 pass", run }));
  assert.equal(opened.created, false);
  assert.equal(opened.verify.ok, true, JSON.stringify(opened.verify));
  assert.equal(readFileSync(runs, "utf8").trim().split("\n").length, 1, "one verify run");
  assert.match(state.body, /npm test: 12 pass/, "the note stays in the body");
  assert.equal(checkRecord(state.body, head).ok, true);
});
