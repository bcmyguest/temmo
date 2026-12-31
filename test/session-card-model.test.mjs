// The model and context window a session shows: the window table, and the Home and session snapshots that read it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { contextWindow, modelWindow } from "../lib/model-windows.ts";
import { processStart } from "../lib/process.ts";
import { recordSession, writeOwned } from "../lib/sessions/registry.ts";
import { reportContext } from "../lib/usage.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const CASES = [
  ["claude", "claude-opus-5-5", 1_000_000],
  ["claude", "claude-haiku-4-5-20251001", 200_000],
  ["claude", "claude-opus-4-6", 200_000],
  ["claude", "claude-opus-4-6[1m]", 1_000_000],
  ["claude", "opus", null],
  ["claude", "claude-unlisted-9", null],
  ["cursor", "cursor-grok-4.6-high-fast", 256_000],
  ["cursor", "claude-opus-5-5-thinking-xhigh", 300_000],
  ["cursor", "claude-opus-5-6-max", 300_000],
  ["cursor", "auto", null],
  ["opencode", "github-copilot/claude-opus-5.5", 1_000_000],
  ["opencode", "halogen/local-model", null],
  ["opencode", "constructor", null],
  ["codex", "gpt-6.2-sol", null],
  ["claude", null, null],
];

test("a model has a window only where the table lists it for that harness", () => {
  for (const [harness, model, window] of CASES) assert.equal(modelWindow(harness, model), window, `${harness} ${model}`);
});

test("the harness's window wins, and tokens past the listed window leave it unknown", () => {
  assert.equal(contextWindow({ tokens: 10, window: 258_400 }, "claude", "claude-opus-5-5"), 258_400);
  assert.equal(contextWindow({ tokens: 200_000, window: null }, "claude", "claude-haiku-4-5"), 200_000);
  assert.equal(contextWindow({ tokens: 200_001, window: null }, "claude", "claude-haiku-4-5"), null);
});

test("snapshots carry the model, and a window for a listed Claude model only", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "temmo-card-model-");
  const cwd = tempDir(t, "temmo-card-model-root-");
  const env = peer => peerEnv(fake, { peer, stateDir, TEMMO_PROJECT: "demo", TEMMO_PEERS: "claude" });
  const proc = { pid: process.pid, start: processStart(process.pid) };
  const session = async (id, model, tokens) => {
    const cfg = { ...loadConfig(env("claude")), session: sessionLabel(id) };
    await recordSession(cfg, { id, cwd, harness: "claude", event: "SessionStart", proc, name: id, ...(model ? { model } : {}) });
    await reportContext(cfg, tokens);
    return cfg;
  };
  await session("listed", "claude-opus-5-5", 100_000);
  await session("unlisted", "claude-unlisted-9", 100_000);
  const held = await session("held", "", 50_000);
  const address = "claude#" + held.session;
  writeOwned(held, { label: held.session, address, peer: "claude", session: held.session, status: "idle", cwd, model: "claude-haiku-4-5" });

  const ui = createUi({ projects: [loadConfig(env("operator"))], env: { ...process.env, HOME: stateDir, CLAUDE_CONFIG_DIR: stateDir } });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const home = await stateWhere(ui, "view=home", d => d.sessions?.length === 3, ctrl.signal);
  const card = name => { const { model, context } = home.sessions.find(s => s.name === name); return { model, context }; };
  assert.deepEqual(card("listed"), { model: "claude-opus-5-5", context: { tokens: 100_000, window: 1_000_000 } });
  assert.deepEqual(card("unlisted"), { model: "claude-unlisted-9", context: { tokens: 100_000, window: null } });
  assert.deepEqual(card("held"), { model: "claude-haiku-4-5", context: { tokens: 50_000, window: 200_000 } }, "the runner's record names the model");

  const project = await stateWhere(ui, "project=demo", d => d.agents?.some(a => a.id === address), ctrl.signal);
  assert.equal(project.agents.find(a => a.id === address).context.window, 200_000, "the session header reads the same window");
});
