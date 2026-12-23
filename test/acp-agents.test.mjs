// The ACP agent registry names commands the runner executes, so the loader takes them only from a file that is the
// runner user's own, and no temmo code may write that file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACP_AGENTS_FILE, acpAgent, acpAgentsFile, isHarnessName, readAcpAgents } from "../lib/acp-agents.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function registry(t, body, mode = 0o600) {
  const home = tempDir(t, "temmo-acp-agents-");
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  mkdirSync(path.join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true, mode: 0o700 });
  if (body !== undefined) writeFileSync(acpAgentsFile(env), typeof body === "string" ? body : JSON.stringify(body), { mode });
  return env;
}

test("an entry with a name, a command and args is an agent; label and env default", (t) => {
  const env = registry(t, { agents: [
    { name: "gemini", command: "gemini", args: ["--experimental-acp"] },
    { name: "copilot", label: "Copilot CLI", command: "/usr/bin/copilot", args: ["--acp"], env: { NO_COLOR: "1" }, mode: "plan" },
    { name: "opencode-acp", command: "opencode", args: ["acp"], asks: false },
    { name: "asking", command: "agent", asks: true },
    { name: "vague", command: "agent", asks: "no" },
  ] });
  assert.equal(acpAgentsFile(env), path.join(env.XDG_CONFIG_HOME, "temmo", ACP_AGENTS_FILE));
  const { agents, problems } = readAcpAgents(env);
  assert.deepEqual(problems.length, 1);
  assert.match(problems[0], /vague: asks must be true or false/);
  assert.deepEqual(agents.slice(2), [
    { name: "opencode-acp", label: "opencode-acp", command: "opencode", args: ["acp"], env: {}, asks: false },
    { name: "asking", label: "asking", command: "agent", args: [], env: {} },
  ]);
  assert.deepEqual(agents.slice(0, 2), [
    { name: "gemini", label: "gemini", command: "gemini", args: ["--experimental-acp"], env: {} },
    { name: "copilot", label: "Copilot CLI", command: "/usr/bin/copilot", args: ["--acp"], env: { NO_COLOR: "1" }, mode: "plan" },
  ]);
  assert.equal(acpAgent("copilot", env).command, "/usr/bin/copilot");
  assert.equal(acpAgent("nobody", env), undefined);
  assert.equal(isHarnessName("gemini", env), true);
  assert.equal(isHarnessName("cursor", env), true);
  assert.equal(isHarnessName("nobody", env), false);
});

test("a missing file is no agents and no problem", (t) => {
  assert.deepEqual(readAcpAgents(registry(t)), { agents: [], problems: [] });
});

test("a bad entry is skipped with its reason and the others load", (t) => {
  const env = registry(t, { agents: [
    { name: "cursor", command: "x" },
    { name: "operator", command: "x" },
    { name: "Bad Name", command: "x" },
    { name: "relative", command: "./bin/agent" },
    { name: "shell", command: "agent", args: "--acp" },
    { name: "envy", command: "agent", env: { "BAD-NAME": "1" } },
    { name: "nocmd" },
    { name: "good", command: "agent" },
    { name: "good", command: "other" },
  ] });
  const { agents, problems } = readAcpAgents(env);
  assert.deepEqual(agents.map((a) => [a.name, a.command]), [["good", "agent"]]);
  assert.equal(problems.length, 8);
  for (const name of ["cursor", "operator", "Bad Name", "relative", "shell", "envy", "nocmd", "good"]) {
    assert.ok(problems.some((p) => p.includes(name)), `a problem names ${name}`);
  }
});

test("a file others can write, a symlink, or a writable directory names no agent", (t) => {
  const agents = { agents: [{ name: "gemini", command: "gemini" }] };
  const loose = registry(t, agents);
  chmodSync(acpAgentsFile(loose), 0o664);
  assert.deepEqual(readAcpAgents(loose).agents, []);
  assert.match(readAcpAgents(loose).problems[0], /writable by group or others/);

  const linked = registry(t);
  const real = path.join(linked.HOME, "elsewhere.json");
  writeFileSync(real, JSON.stringify(agents), { mode: 0o600 });
  symlinkSync(real, acpAgentsFile(linked));
  assert.deepEqual(readAcpAgents(linked).agents, []);
  assert.match(readAcpAgents(linked).problems[0], /symlink/);

  const openDir = registry(t, agents);
  chmodSync(path.dirname(acpAgentsFile(openDir)), 0o777);
  assert.deepEqual(readAcpAgents(openDir).agents, []);
  assert.match(readAcpAgents(openDir).problems[0], /writable by group or others/);
});

test("text that is not the registry shape names no agent", (t) => {
  assert.match(readAcpAgents(registry(t, "{not json")).problems[0], /ignored/);
  assert.match(readAcpAgents(registry(t, { gemini: { command: "gemini" } })).problems[0], /"agents"/);
});

// Every source file that names the registry file. Only the loader may; a new name here is a new reader or writer to review.
function sourcesNaming(needle) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (["node_modules", "dist", ".git", "test", "docs", "site"].includes(entry)) continue;
      const file = path.join(dir, entry);
      if (statSync(file).isDirectory()) walk(file);
      else if (/\.(ts|tsx|mjs|js|json)$/.test(entry) && readFileSync(file, "utf8").includes(needle)) found.push(path.relative(ROOT, file));
    }
  };
  for (const dir of ["lib", "runner", "scripts", "web", "commands", "hooks", "harness-core"]) walk(path.join(ROOT, dir));
  return found.sort();
}

test("only the loader names the registry file, and it never writes", () => {
  assert.deepEqual(sourcesNaming(ACP_AGENTS_FILE), ["lib/acp-agents.ts"]);
  const loader = readFileSync(path.join(ROOT, "lib", "acp-agents.ts"), "utf8");
  assert.doesNotMatch(loader, /writeFile|appendFile|createWriteStream|renameSync|writeFileAtomic|\bopenSync\b/);
});
