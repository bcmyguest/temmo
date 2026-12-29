// Ignored files in a sandbox's work copies never reach the host: a close that keeps or deletes the sandbox says so, while
// rebuildable ignored output (lib/prune.ts's allowlist, and a Cargo worktree's target/) alone says nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);
const NAME = harnessSandboxName("claude", "demo");
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

function lab(t) {
  const home = tempDir(t, "temmo-sandbox-ignored-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();
  git(root, "init", "--quiet", "-b", "main");
  writeFileSync(path.join(root, "host.txt"), "host\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  const tree = path.join(home, "wt-a");
  git(root, "worktree", "add", "--quiet", "-b", "wt-a", tree);
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claude":"x"}\n', { mode: 0o600 });
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, TEMMO_CLAUDE_BIN: claude,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  const box = (...rest) => path.join(home, "sandboxes", NAME, ...rest);
  const sandboxes = () => (existsSync(env.FAKE_OPENSHELL_STATE) ? JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes.map((s) => s.name) : []);
  const logs = [];
  const open = (sandbox, cwd) => sandbox.open({ project: "demo", cwd, home, log: (line) => logs.push(line) });
  // Writes an ignored file into a sandbox work copy, the way a session's local config or build output would be there.
  const ignoredFile = (copy, pattern, rel, body = "x\n") => {
    const dir = box("work", copy);
    mkdirSync(path.join(dir, ".git", "info"), { recursive: true });
    const exclude = path.join(dir, ".git", "info", "exclude");
    writeFileSync(exclude, `${existsSync(exclude) ? readFileSync(exclude, "utf8") : ""}${pattern}\n`);
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  return { home, root, tree, git, env, box, sandboxes, logs, open, ignoredFile };
}

test("a close that deletes the sandbox says its ignored files never reached the host", async (t) => {
  const l = lab(t);
  const a = await l.open(createClaudeSandbox({ env: l.env }), l.tree);
  l.ignoredFile("wt-a", "secret/", "secret/token.txt", "token\n");
  const tells = [];
  assert.equal(await a.close((line) => l.logs.push(line), { tell: async (text) => { tells.push(text); } }), true);
  assert.deepEqual(l.sandboxes(), [], "the sandbox is deleted");
  assert.ok(l.logs.some((line) => /goes with ignored files that never reach the host/.test(line)), l.logs.join("\n"));
  assert.ok(l.logs.some((line) => line.includes("secret/token.txt")), l.logs.join("\n"));
  assert.equal(tells.length, 1, tells.join("\n"));
  assert.match(tells[0], /never reached the host/);
  assert.ok(tells[0].includes("secret/token.txt"), tells[0]);
});

test("a close that keeps the sandbox says its ignored files stay only in the sandbox", async (t) => {
  const l = lab(t);
  const a = await l.open(createClaudeSandbox({ env: l.env }), l.tree);
  // Another session's unlanded copy keeps the sandbox past this close.
  const other = l.box("work", "earlier");
  execFileSync("git", ["clone", "--quiet", l.root, other]);
  writeFileSync(path.join(other, "only-here.txt"), "work\n");
  l.ignoredFile("wt-a", "secret/", "secret/token.txt", "token\n");
  const tells = [];
  assert.equal(await a.close((line) => l.logs.push(line), { tell: async (text) => { tells.push(text); } }), true);
  assert.deepEqual(l.sandboxes(), [NAME], l.logs.join("\n"));
  assert.ok(l.logs.some((line) => /stays with ignored files that never reach the host/.test(line)), l.logs.join("\n"));
  assert.ok(l.logs.some((line) => line.includes("secret/token.txt")), l.logs.join("\n"));
  assert.equal(tells.length, 1, tells.join("\n"));
  assert.match(tells[0], /never reach the host/);
  assert.match(tells[0], /Copy them out before you delete the sandbox/);
  assert.ok(tells[0].includes("secret/token.txt"), tells[0]);
});

test("rebuildable ignored output alone says nothing at a close", async (t) => {
  const l = lab(t);
  const a = await l.open(createClaudeSandbox({ env: l.env }), l.tree);
  l.ignoredFile("wt-a", "dist/", "dist/out.js", "built\n");
  l.ignoredFile("wt-a", "node_modules/", "node_modules/pkg/index.js", "dep\n");
  const tells = [];
  assert.equal(await a.close((line) => l.logs.push(line), { tell: async (text) => { tells.push(text); } }), true);
  assert.deepEqual(l.sandboxes(), []);
  assert.ok(!l.logs.some((line) => /ignored files/.test(line)), l.logs.join("\n"));
  assert.deepEqual(tells, []);
});

test("a Cargo worktree's target/ is rebuildable and says nothing at a close", async (t) => {
  const l = lab(t);
  const a = await l.open(createClaudeSandbox({ env: l.env }), l.tree);
  writeFileSync(path.join(l.box("work", "wt-a"), "Cargo.toml"), "[package]\nname = \"x\"\nversion = \"0.0.0\"\n");
  l.ignoredFile("wt-a", "target/", "target/debug/x", "built\n");
  const tells = [];
  assert.equal(await a.close((line) => l.logs.push(line), { tell: async (text) => { tells.push(text); } }), true);
  assert.deepEqual(l.sandboxes(), []);
  assert.ok(!l.logs.some((line) => /ignored files/.test(line)), l.logs.join("\n"));
  assert.deepEqual(tells, []);
});
