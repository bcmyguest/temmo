// A sandbox kept for one unlanded copy does not collect another copy from each later session, and a copy goes only when the
// host has all of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter, { sandboxName } from "../runner/adapters/cursor.mjs";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { createClaimLedger, makeExec, releaseClaim } from "../lib/sandbox-claims.ts";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
const CURSOR = fileURLToPath(new URL("./helpers/fake-cursor-agent.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();

function lab(t) {
  const home = tempDir(t, "temmo-kept-copies-");
  const root = path.join(home, "repo");
  mkdirSync(root);
  writeFileSync(path.join(root, "host.txt"), "host\n");
  git(root, "init", "--quiet", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".claude"));
  writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claude":"x"}\n', { mode: 0o600 });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const tree = path.join(home, "cursor-tree");
  mkdirSync(tree);
  for (const bin of ["cursor-agent", "node"]) writeFileSync(path.join(tree, bin), "#!/bin/sh\nexit 0\n");
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_OPENSHELL_BIN: FAKE, TEMMO_CLAUDE_BIN: claude,
    TEMMO_CURSOR_BIN: CURSOR, FAKE_SANDBOX_CURSOR_BIN: CURSOR, TEMMO_CURSOR_TREE: tree, FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  const logs = [];
  return { home, root, env, logs, log: (line) => logs.push(line) };
}

// Each harness as open(extra) -> handle, over one adapter, so sessions share what it remembers.
const HARNESSES = {
  claude: (l) => {
    const sandbox = createClaudeSandbox({ env: l.env });
    return { work: path.join(l.home, "sandboxes", harnessSandboxName("claude", "demo"), "work"), open: () => sandbox.open({ project: "demo", cwd: l.root, home: l.home, log: l.log }).then((box) => ({ close: (opts) => box.close(l.log, opts) })) };
  },
  cursor: (l) => {
    const adapter = cursorAdapter({ env: l.env });
    const ctx = { emit() {}, log: l.log, signal: new AbortController().signal };
    return {
      work: path.join(l.home, "sandboxes", sandboxName("demo"), "work"),
      open: (extra = {}) => adapter.open({ project: "demo", cwd: l.root, place: "openshell", permissionMode: "full-access", permission: { force: true }, env: l.env, ...extra }, ctx),
    };
  },
};

// A copy with work the host lacks, which keeps the sandbox past every close.
function holdSandbox(l, work) {
  const other = path.join(work, "earlier");
  execFileSync("git", ["clone", "--quiet", l.root, other]);
  writeFileSync(path.join(other, "only-here.txt"), "work\n");
}

for (const [harness, make] of Object.entries(HARNESSES)) {
  test(`${harness}: later sessions leave no copy in a sandbox that is kept for an earlier one`, async (t) => {
    const l = lab(t);
    const { work, open } = make(l);
    for (const n of [1, 2, 3]) {
      const session = await open();
      if (n === 1) holdSandbox(l, work);
      writeFileSync(path.join(work, "repo", `loose-${n}.txt`), "lands\n");
      await session.close();
      assert.ok(existsSync(path.join(l.root, `loose-${n}.txt`)), `session ${n} landed`);
      assert.deepEqual(readdirSync(work).filter((name) => !name.startsWith(".")), ["earlier"], l.logs.join("\n"));
    }
    assert.ok(existsSync(path.join(work, "earlier", "only-here.txt")));
  });

  test(`${harness}: a copy whose landing failed stays`, async (t) => {
    const l = lab(t);
    const { work, open } = make(l);
    const session = await open();
    holdSandbox(l, work);
    writeFileSync(path.join(work, "repo", "unlanded.txt"), "only here\n");
    git(l.root, "commit", "--quiet", "--allow-empty", "-m", "the host moved on");
    writeFileSync(path.join(l.root, "host.txt"), "the host is dirty\n");
    await session.close();
    assert.ok(existsSync(path.join(work, "repo", "unlanded.txt")), l.logs.join("\n"));
  });
}

test("a close that ends only the handle leaves the session's copy", async (t) => {
  const l = lab(t);
  const { work, open } = HARNESSES.claude(l);
  const session = await open();
  holdSandbox(l, work);
  await session.close({ keepWork: true });
  assert.ok(existsSync(path.join(work, "repo", ".git")), l.logs.join("\n"));
});

test("a copy that a new session claimed during the close stays", async (t) => {
  const l = lab(t);
  const { work, open } = HARNESSES.claude(l);
  const name = harnessSandboxName("claude", "demo");
  const first = await open();
  holdSandbox(l, work);
  await first.close({ keepWork: true });
  const ledger = createClaimLedger();
  ledger.claim(name, "one", "repo");
  const real = makeExec(FAKE, l.env);
  const exec = async (...args) => { const out = await real(...args); if (!ledger.holds(name, "one")) ledger.claim(name, "two", "repo"); return out; };
  assert.equal(await releaseClaim({ openshell: FAKE, env: l.env, ledger, name, id: "one", project: "demo", owner: "claude-demo", cwd: l.root, log: l.log, landing: { label: "claude", trailer: "" }, exec }), true);
  assert.ok(existsSync(path.join(work, "repo", ".git")), l.logs.join("\n"));
});

test("cursor: a team member still finds the shared worktree after a close that kept the sandbox", async (t) => {
  const l = lab(t);
  const { open } = HARNESSES.cursor(l);
  const first = await open({ patternRun: "run-1" });
  const work = path.join(l.home, "sandboxes", readdirSync(path.join(l.home, "sandboxes"))[0], "work");
  holdSandbox(l, work);
  await first.close();
  const second = await open({ patternRun: "run-1" });
  assert.ok(existsSync(path.join(work, "repo", ".git")), l.logs.join("\n"));
  await second.close();
});

test("cursor: loose work a second session on the folder could not land survives the next open", async (t) => {
  const l = lab(t);
  const { work, open } = HARNESSES.cursor(l);
  const [a, b] = [await open(), await open()];
  await a.close();
  writeFileSync(path.join(work, "repo", "second.txt"), "only here\n");
  git(l.root, "commit", "--quiet", "--allow-empty", "-m", "the host moved on");
  writeFileSync(path.join(l.root, "host.txt"), "the host is dirty\n");
  await b.close();
  git(l.root, "checkout", "--quiet", "host.txt");
  const c = await open();
  assert.ok(readdirSync(work).some((name) => existsSync(path.join(work, name, "second.txt"))), l.logs.join("\n"));
  await c.close();
});

test("cursor: a new session does not replace the loose work of one still open on the folder", async (t) => {
  const l = lab(t);
  const { work, open } = HARNESSES.cursor(l);
  const [a, b] = [await open(), await open()];
  await a.close();
  writeFileSync(path.join(work, "repo", "second.txt"), "in progress\n");
  const c = await open();
  assert.ok(readdirSync(work).some((name) => existsSync(path.join(work, name, "second.txt"))), l.logs.join("\n"));
  await b.close();
  await c.close();
});
