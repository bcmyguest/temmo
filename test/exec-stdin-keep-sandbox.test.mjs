// A handle that closes while its session goes on (keepWork) leaves the sandbox, which holds the conversation, even when it
// was the last one and all its work is on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
const CURSOR = fileURLToPath(new URL("./helpers/fake-cursor-agent.mjs", import.meta.url));

function lab(t) {
  const home = tempDir(t, "temmo-keep-sandbox-");
  const root = path.join(home, "repo");
  const tree = path.join(home, "cursor-tree");
  for (const dir of [root, tree, path.join(home, ".claude"), path.join(home, ".config", "temmo")]) mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  git("init", "--quiet", "--template=", "-b", "main");
  git("commit", "--quiet", "--allow-empty", "-m", "init");
  writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claude":"x"}\n', { mode: 0o600 });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  for (const bin of ["cursor-agent", "node"]) writeFileSync(path.join(tree, bin), "#!/bin/sh\nexit 0\n");
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_OPENSHELL_BIN: FAKE, TEMMO_CLAUDE_BIN: claude,
    TEMMO_CURSOR_BIN: CURSOR, FAKE_SANDBOX_CURSOR_BIN: CURSOR, TEMMO_CURSOR_TREE: tree, FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  return { home, root, env, count: () => JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes.length };
}

test("claude: the sandbox stays for the next handle and goes with the session", async (t) => {
  const l = lab(t);
  const sandbox = createClaudeSandbox({ env: l.env });
  const open = (resume) => sandbox.open({ project: "demo", cwd: l.root, home: l.home, log: () => {}, id: "claude#1", resume });
  await (await open(false)).close(() => {}, { keepWork: true });
  assert.equal(l.count(), 1);
  await (await open(true)).close(() => {});
  assert.equal(l.count(), 0);
});

test("cursor: the sandbox stays, the resume takes the claim over, and the last close deletes it", async (t) => {
  const l = lab(t);
  const adapter = cursorAdapter({ env: l.env });
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  const spec = { project: "demo", cwd: l.root, place: "openshell", permissionMode: "full-access" };
  const first = await adapter.open({ ...spec, permission: { force: true }, env: l.env, address: "cursor#1" }, ctx);
  assert.ok(first.stdin.fits(1000));
  await first.close({ keepWork: true });
  assert.equal(l.count(), 1);
  const next = await adapter.resume({ ...spec, address: "cursor#1", nativeId: first.nativeId, status: "idle" }, ctx, l.env);
  await next.close();
  assert.equal(l.count(), 0);
});
