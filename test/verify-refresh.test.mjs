// An approved PR of an ended run, red on an old base, moves onto main with its approval and gets a fresh verify.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { formatRecord } from "../harness-core/verify.mjs";
import { execRun } from "../lib/land.ts";
import { headApproval } from "../lib/merge-sweep.ts";
import { refreshRedVerifies } from "../lib/verify-refresh.ts";
import { tempDir } from "./helpers/tmp.mjs";

const RUN = "mxabc123def456";
const BRANCH = `team/${RUN}`;
const REVIEWER = "claude#reviewer1";
const git = (cwd, ...argv) => execFileSync("git", argv, { cwd, encoding: "utf8", env: process.env }).trim();
const commit = (cwd, file, text, message) => { writeFileSync(join(cwd, file), text); git(cwd, "add", file); git(cwd, "commit", "--quiet", "-m", message); return git(cwd, "rev-parse", "HEAD"); };

// origin with main at m1, a PR branch on m1, then main moves to m2. edit picks the PR's change to b.txt.
function repo(t, { conflict = false } = {}) {
  const dir = tempDir(t, "temmo-verify-refresh-");
  const origin = join(dir, "origin.git");
  const work = join(dir, "work");
  const host = join(dir, "host");
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(dir, "clone", "--quiet", origin, work);
  commit(work, "a.txt", "1\n", "m1");
  git(work, "push", "--quiet", "origin", "main");
  git(work, "switch", "--quiet", "-c", BRANCH);
  const head = commit(work, "b.txt", "pr\n", "pr change");
  git(work, "push", "--quiet", "origin", BRANCH);
  git(origin, "update-ref", "refs/pull/7/head", head);
  git(work, "switch", "--quiet", "main");
  const main = commit(work, conflict ? "b.txt" : "a.txt", "2\n", "m2");
  git(work, "push", "--quiet", "origin", "main");
  git(dir, "clone", "--quiet", origin, host);
  return { origin, host, head, main };
}

function harness({ host, head, exitCode = 1, runStatus = "done" }) {
  const body = formatRecord({ sha: head, exitCode, output: "x", command: "prek" });
  const tasks = [{ id: "t1", status: "decided", progress: [{ by: REVIEWER, text: `approved ${head}` }] }];
  const store = { list: () => tasks, update: async (id, patch) => { const task = tasks.find((item) => item.id === id); task.progress.push(patch.progress); return task; } };
  const verified = [];
  // gh answers from the fixture; git and sh run for real against the host clone.
  const run = async (file, argv, options) => file === "gh"
    ? { status: 0, stdout: JSON.stringify([{ number: 7, url: "https://example.test/pr/7", headRefName: BRANCH, headRefOid: head, body }]), stderr: "" }
    : execRun(file, argv, options);
  return {
    tasks, verified,
    options: {
      cwd: host, run, tasks: store,
      runOf: (id) => (id === RUN ? { id: RUN, status: runStatus, sessions: { reviewer: REVIEWER } } : undefined),
      live: () => runStatus === "running",
      verify: async (url, cwd, rev) => { verified.push(rev); return { ok: true, sha: rev, exitCode: 0 }; },
    },
  };
}

test("a red verify on an old base moves onto main, keeps its approval and is recorded again", async (t) => {
  const { origin, host, head, main } = repo(t);
  const h = harness({ host, head });
  const lines = await refreshRedVerifies(h.options);
  const moved = git(origin, "rev-parse", `refs/heads/${BRANCH}`);
  assert.notEqual(moved, head);
  assert.equal(git(origin, "rev-parse", `${moved}^`), main, "the PR now sits on main");
  assert.deepEqual(h.verified, [moved]);
  assert.equal(headApproval(h.tasks, moved, "merge-sweep", new Set([REVIEWER]))?.id, "t1", "the approval carries to the new head");
  assert.match(lines.join("\n"), /moved onto main/);
});

test("a PR of a running run, or one whose rebase conflicts, stays where it is", async (t) => {
  const live = repo(t);
  const running = harness({ host: live.host, head: live.head, runStatus: "running" });
  assert.deepEqual(await refreshRedVerifies(running.options), []);
  assert.equal(git(live.origin, "rev-parse", `refs/heads/${BRANCH}`), live.head);

  const clash = repo(t, { conflict: true });
  const conflicted = harness({ host: clash.host, head: clash.head });
  const lines = await refreshRedVerifies(conflicted.options);
  assert.equal(git(clash.origin, "rev-parse", `refs/heads/${BRANCH}`), clash.head);
  assert.deepEqual(conflicted.verified, []);
  assert.match(lines.join("\n"), /conflicts/);
});

test("a green verify at the head is left alone", async (t) => {
  const { origin, host, head } = repo(t);
  const h = harness({ host, head, exitCode: 0 });
  assert.deepEqual(await refreshRedVerifies(h.options), []);
  assert.equal(git(origin, "rev-parse", `refs/heads/${BRANCH}`), head);
});

// A pre-push hook in the host checkout, as prek installs: it needs the checkout's node_modules (tla-tie runs danger).
function prePush(host, script) {
  const hooks = join(host, ".git", "hooks");
  writeFileSync(join(hooks, "pre-push"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(hooks, "pre-push"), 0o755);
  git(host, "config", "core.hooksPath", hooks);
}

test("the rebased push runs the pre-push hooks with the checkout's node_modules, and a refusal names the hook and rule", async (t) => {
  const ok = repo(t);
  mkdirSync(join(ok.host, "node_modules"));
  prePush(ok.host, 'test -d node_modules || { echo "- hook id: tla-tie" >&2; exit 1; }');
  const h = harness({ host: ok.host, head: ok.head });
  assert.match((await refreshRedVerifies(h.options)).join("\n"), /moved onto main/);
  assert.notEqual(git(ok.origin, "rev-parse", `refs/heads/${BRANCH}`), ok.head);
  assert.ok(existsSync(join(ok.host, "node_modules")), "the checkout keeps its node_modules");

  const gated = repo(t);
  mkdirSync(join(gated.host, "node_modules"));
  prePush(gated.host, 'printf "%s\\n" "- hook id: oncebitten-gate-system" "  ui-sdk-in-tsx: web/app/x.jsx:49: move it" >&2; exit 1');
  const refused = harness({ host: gated.host, head: gated.head });
  const lines = await refreshRedVerifies(refused.options);
  assert.equal(git(gated.origin, "rev-parse", `refs/heads/${BRANCH}`), gated.head);
  assert.deepEqual(refused.verified, []);
  assert.match(lines.join("\n"), /push of the rebased branch refused: hook oncebitten-gate-system failed; oncebitten ui-sdk-in-tsx at web\/app\/x\.jsx:49/);
});
