// Only a prompt typed at a terminal marks the operator present: the hook runs under a fake `claude` on a real pty.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";
import { WAKE_PROMPT } from "../lib/machine-prompt.ts";
import { projectMode, storedMode } from "../lib/mode.ts";
import { typedAtTerminal } from "../lib/terminal-prompt.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
const pty = process.platform === "linux" && spawnSync("script", ["--version"]).status === 0;
const proc = { pid: 1, start: "1", headless: false };
const NOW = 1_800_000_000_000;
const typed = (over = {}) => typedAtTerminal({ harness: "claude", prompt: "Fix the test", proc, env: {}, now: NOW, readAt: () => NOW - 1000, ...over });

test("a prompt counts only from an interactive harness whose input is a terminal", () => {
  assert.equal(typed(), true);
  assert.equal(typed({ harness: "codex" }), true);
  assert.equal(typed({ harness: "cursor" }), false, "Cursor stays manual");
  assert.equal(typed({ proc: null }), false);
  assert.equal(typed({ proc: { ...proc, headless: true } }), false, "claude -p");
  assert.equal(typed({ readAt: () => null }), false, "input is a pipe or socket");
});

test("prompts temmo sends, and any prompt in a session it owns, never count", () => {
  for (const prompt of ["[temmo] 1 new peer message(s).", WAKE_PROMPT, "<task-notification>done", ""]) assert.equal(typed({ prompt }), false, prompt);
  for (const env of [{ TEMMO_OWNED: "claude" }, { TEMMO_MANAGED: "1" }, { TEMMO_BUILDER: "1" }, { TEMMO_SYSTEM_PROMPT: "1" }, { TEMMO_WAKE: "1" }]) {
    assert.equal(typed({ env }), false, Object.keys(env)[0]);
  }
});

test("with Remote Control connected, a prompt counts only when the terminal was just read", () => {
  const env = { CLAUDE_CODE_BRIDGE_SESSION_ID: "bridge" };
  assert.equal(typed({ env, readAt: () => NOW - 10_000 }), true);
  assert.equal(typed({ env, readAt: () => NOW - 3_600_000 }), false, "sent from the phone");
  assert.equal(typed({ readAt: () => NOW - 3_600_000 }), true, "without Remote Control the read time does not matter");
});

// A stand-in for Claude: it runs the real hook on one prompt, as its child, on whatever stdin it was given.
const CLAUDE = `
const { spawnSync } = require("node:child_process");
const { readFileSync, utimesSync } = require("node:fs");
const { prompt, idleTty, env } = JSON.parse(readFileSync(process.env.CASE, "utf8"));
if (idleTty) utimesSync("/proc/self/fd/0", new Date(Date.now() - 3_600_000), new Date());
spawnSync(process.execPath, [${JSON.stringify(HOOK)}, "--host", "claude"], { env: { ...process.env, ...env },
  input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "pty-session", cwd: "/tmp", prompt }) });
`;

test("the hook marks the operator present for a typed prompt, and for none that temmo or the phone sent", { skip: !pty }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const bin = join(tempDir(t, "temmo-pty-"), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), CLAUDE);
  const submit = async ({ terminal = true, args = "", ...input }) => {
    const env = peerEnv(fake, { peer: "alice" });
    const file = join(tempDir(t, "temmo-case-"), "case.json");
    writeFileSync(file, JSON.stringify(input));
    const command = `'${process.execPath}' '${join(bin, "claude")}' ${args}`;
    const child = terminal ? spawn("script", ["-qec", command, "/dev/null"], { env: { ...env, CASE: file, SHELL: "/bin/sh" }, stdio: ["pipe", "ignore", "inherit"] })
      : spawn("/bin/sh", ["-c", command], { env: { ...env, CASE: file }, stdio: ["pipe", "ignore", "inherit"] });
    await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    const cfg = loadConfig({ ...env, TEMMO_SESSION: "aabbccddeeff0123" });
    return [Boolean(projectMode(cfg)?.prompt), storedMode(cfg).mode];
  };
  const present = [true, "off"];
  const unseen = [false, "off"];
  assert.deepEqual(await submit({ prompt: "Fix the test" }), present);
  assert.deepEqual(await submit({ prompt: "Fix the test", terminal: false }), unseen, "no terminal");
  assert.deepEqual(await submit({ prompt: "Fix the test", args: "-p" }), unseen, "headless");
  assert.deepEqual(await submit({ prompt: WAKE_PROMPT }), unseen, "wake prompt");
  assert.deepEqual(await submit({ prompt: "[temmo] 1 new peer message(s)." }), unseen, "pushed message");
  assert.deepEqual(await submit({ prompt: "Build the page", env: { TEMMO_OWNED: "claude" } }), unseen, "runner-owned session");
  assert.deepEqual(await submit({ prompt: "Fix the test", env: { CLAUDE_CODE_BRIDGE_SESSION_ID: "b" }, idleTty: true }), unseen, "Remote Control");
  assert.deepEqual(await submit({ prompt: "Fix the test", env: { CLAUDE_CODE_BRIDGE_SESSION_ID: "b" } }), present, "typed while Remote Control is connected");
});
