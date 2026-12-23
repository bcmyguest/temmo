// A configured ACP agent (lib/acp-agents.ts) is a harness name everywhere a built-in is: parsing, peers, the picker,
// limits, the spawn tools' schemas. Where it cannot go (the OpenShell sandbox) the refusal names it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acpAgentsFile } from "../lib/acp-agents.ts";
import { loadConfig } from "../lib/config.ts";
import { parseHarnessModel } from "../lib/harness.ts";
import { classifyLimit, limitFromRunError } from "../lib/limits.ts";
import { availableHarnesses, hostOnlyAgent, spawnHostRefusal, startRefusal } from "../lib/sessions/launch.ts";
import { offersSessionGrant } from "../web/lib/a2ui.js";
import { DEFAULT_MODEL_LABEL, flatModels, listsNoModels, modelGroups, modelLabel, runsOutsideSandbox } from "../web/lib/new-session.js";
import { quietEnv } from "./helpers/surface-env.mjs";
import { snapshotMcp } from "./helpers/surface-snapshot.mjs";
import { scaled } from "./helpers/time.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const AGENTS = [
  { name: "gemini", label: "Gemini CLI", command: "gemini-acp", args: ["--acp"] },
  { name: "absent", command: "no-such-acp-binary" },
];

// A throwaway HOME whose registry names one installed agent (gemini) and one whose command is missing (absent).
function home(t, { defaults } = {}) {
  const dir = tempDir(t, "temmo-acp-surfaces-");
  const config = path.join(dir, ".config", "temmo");
  const bin = path.join(dir, "bin");
  mkdirSync(config, { recursive: true, mode: 0o700 });
  mkdirSync(bin);
  const env = { HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), PATH: bin };
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: AGENTS }), { mode: 0o600 });
  writeFileSync(path.join(bin, "gemini-acp"), "#!/bin/sh\n");
  chmodSync(path.join(bin, "gemini-acp"), 0o755);
  if (defaults) writeFileSync(path.join(config, "defaults.json"), JSON.stringify(defaults));
  return env;
}

test("harness:model parses for a configured agent and still refuses an unknown name", (t) => {
  const env = home(t);
  assert.deepEqual(parseHarnessModel("gemini", env), { harness: "gemini", model: "" });
  assert.deepEqual(parseHarnessModel("gemini:gemini-3-pro", env), { harness: "gemini", model: "gemini-3-pro" });
  assert.deepEqual(parseHarnessModel("codex:gpt-5", env), { harness: "codex", model: "gpt-5" });
  assert.equal(parseHarnessModel("nobody:model", env), null);
});

test("a configured agent is startable when its command resolves, and joins a project's listed peers", (t) => {
  const env = home(t);
  const listed = loadConfig({ ...env, TEMMO_PROJECT: "demo", TEMMO_PEER: "operator", TEMMO_PEERS: "codex,operator" }, { cwd: env.HOME });
  assert.deepEqual(listed.peers, ["codex", "operator", "gemini", "absent"]);
  assert.deepEqual(availableHarnesses(listed, env), ["gemini"]);
  // No peer list means every name is a peer already: nothing is added.
  assert.deepEqual(loadConfig({ ...env, TEMMO_PROJECT: "demo", TEMMO_PEER: "operator" }, { cwd: env.HOME }).peers, []);
});

test("an agent starts only in agent mode", (t) => {
  const env = home(t);
  assert.equal(startRefusal("gemini", "agent", undefined, env), "");
  assert.match(startRefusal("gemini", "plan", undefined, env), /mode/);
  assert.notEqual(startRefusal("nobody", "agent", undefined, env), "");
});

test("where the sandbox is the default place, an agent is named as host-only; a built-in never is", (t) => {
  const sandbox = home(t, { defaults: { startPlace: "openshell" } });
  assert.equal(hostOnlyAgent("gemini", true, sandbox), "Gemini CLI");
  assert.equal(hostOnlyAgent("gemini", false, sandbox), "");
  assert.equal(hostOnlyAgent("codex", true, sandbox), "");
  const folder = home(t, { defaults: { startPlace: "folder" } });
  assert.equal(hostOnlyAgent("gemini", true, folder), "");
});

test("the spawn refusal names the agent, the sandbox and the host", (t) => {
  const text = spawnHostRefusal("gemini", home(t));
  for (const word of ["Gemini CLI", "OpenShell", "not started on the host"]) assert.ok(text.includes(word), `${word} missing from: ${text}`);
});

test("spawn_agent's schema passes a configured agent's name, so the runner's refusal reaches the caller", { timeout: scaled(15000) }, async (t) => {
  const env = home(t);
  const listed = await snapshotMcp(fileURLToPath(new URL("../scripts/temmo-mcp.mjs", import.meta.url)), { args: ["claude"], env: quietEnv({ HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }) });
  const harness = new RegExp(listed.tools.find((tool) => tool.name === "spawn_agent").inputSchema.properties.harness.pattern);
  for (const good of ["codex", "gemini", "gemini:gemini-3-pro", "absent"]) assert.ok(harness.test(good), good);
  for (const bad of ["", "vim", "Gemini", "gemini:", "pi"]) assert.ok(!harness.test(bad), bad);
});

test("an agent's usage-limit error is classified under its own name; an unknown harness is not classified", (t) => {
  const env = home(t);
  const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
  const event = { kind: "run_error", message: "You've reached your usage limit. Resets in 5 hours." };
  const cursor = classifyLimit("cursor", event);
  const agent = classifyLimit("gemini", event);
  assert.ok(cursor && agent);
  assert.deepEqual(agent, { ...cursor, harness: "gemini" });
  assert.equal(limitFromRunError("gemini", event.message)?.harness, "gemini");
  assert.equal(classifyLimit("gemini", { kind: "run_error", message: "ENOENT: no such file" }), null);
  assert.equal(classifyLimit("nobody", event), null);
});

test("the model menu gives a harness with no model list one default-model row", () => {
  const models = { codex: ["gpt-5", "gpt-5-mini"], cursor: ["composer-2"] };
  assert.equal(listsNoModels(models, "gemini"), true);
  assert.equal(listsNoModels(models, "codex"), false);
  // While nothing has loaded, no harness is known to lack a list.
  assert.equal(listsNoModels({}, "gemini"), false);
  const groups = modelGroups({ startable: ["codex", "gemini"], models });
  assert.deepEqual(groups, [
    { harness: "codex", label: "Codex", models: ["gpt-5", "gpt-5-mini"] },
    { harness: "gemini", label: "gemini", models: [""] },
  ]);
  assert.deepEqual(flatModels(groups).at(-1), { harness: "gemini", model: "" });
  assert.deepEqual(modelGroups({ startable: ["codex", "gemini"], models, query: "gemini" }).map((group) => group.harness), ["gemini"]);
  assert.deepEqual(modelGroups({ startable: ["codex", "gemini"], models, query: DEFAULT_MODEL_LABEL }).map((group) => group.harness), ["gemini"]);
  assert.equal(modelLabel({ harness: "gemini", model: "" }), "gemini");
});

test("the composer says an agent runs outside the sandbox only when the sandbox is the default and offered", () => {
  const base = { startPlace: "openshell", places: ["folder", "worktree", "openshell"], harness: "gemini", sandboxHarnesses: ["claude", "codex"] };
  assert.equal(runsOutsideSandbox(base), true);
  assert.equal(runsOutsideSandbox({ ...base, harness: "codex" }), false);
  assert.equal(runsOutsideSandbox({ ...base, startPlace: "folder" }), false);
  assert.equal(runsOutsideSandbox({ ...base, places: ["folder"] }), false);
  assert.equal(runsOutsideSandbox({ ...base, harness: "" }), false);
});

test("an owned agent's permission card offers the session grant; the non-ACP built-ins do not", () => {
  assert.equal(offersSessionGrant({ owned: true, harness: "gemini" }), true);
  assert.equal(offersSessionGrant({ owned: true, harness: "cursor" }), true);
  assert.equal(offersSessionGrant({ owned: false, harness: "gemini" }), false);
  assert.equal(offersSessionGrant({ owned: true, harness: "gemini", questions: [{}] }), false);
  for (const harness of ["claude", "codex", "opencode", "pi"]) assert.equal(offersSessionGrant({ owned: true, harness }), false, harness);
});
