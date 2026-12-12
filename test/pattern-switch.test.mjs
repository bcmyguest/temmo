// Switching a live pattern member to another model: the failover path with the operator as reason, the DOT member check,
// and the mid-turn refusal (the runner's switchPattern).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { validateMember } from "../lib/catalog/teams.ts";
import { failoverRole, runStatus, startRun, switchBlocker, switchRun } from "../lib/pattern-runs.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const MODELS = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-6.2-sol"], cursor: ["auto", "deepseek-v41-flash-1017-high"] };
const TEAM = `digraph "duo" {
  pm [agent="cursor:auto", prompt="Plan.", fallback="claude:claude-opus-5-5"];
  engineer [agent="claude:claude-haiku-5-5", prompt="Build."];
  pm -> engineer [on="go", required=true];
  engineer -> done [on="built", required=true];
}`;

async function fixture(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-pattern-switch-");
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, ".temmo", "teams", "duo"), { recursive: true });
  writeFileSync(path.join(root, ".temmo", "teams", "duo", "team.dot"), TEAM);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex,cursor" }]));
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [] }));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex,cursor", TEMMO_PROJECT: "demo" }), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  return { env, cfg: loadConfig(env) };
}

function fakeStart(down = []) {
  const calls = [];
  const start = async (_cfg, options) => {
    calls.push(options);
    if (down.includes(options.harness)) return { status: "failed", detail: `${options.harness} is offline` };
    return { status: "started", session: `${options.harness}#${calls.length.toString(16).padStart(16, "0")}` };
  };
  return { calls, start };
}

test("switchBlocker refuses a member mid-turn or already switching, and passes an idle one", () => {
  assert.equal(switchBlocker({ status: "idle" }, "pm#1"), "");
  assert.match(switchBlocker({ status: "running" }, "pm#1"), /mid-turn/);
  assert.match(switchBlocker({ status: "idle", switchingPattern: true }, "pm#1"), /mid-turn/);
});

test("a switch moves a live role to the chosen model: the brief and a takeover line carry over, the run records reason operator", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "running");
  const old = started.session;
  const next = fakeStart();
  const moved = await failoverRole(cfg, started.id, old, "operator", { env, start: next.start, to: { harness: "codex", model: "gpt-6.2-sol" } });
  assert.deepEqual(moved, { status: "replaced", session: moved.session, label: "codex:gpt-6.2-sol" });
  assert.equal(next.calls.length, 1);
  assert.equal(next.calls[0].harness, "codex");
  assert.match(next.calls[0].prompt, /Plan\./);
  assert.match(next.calls[0].prompt, new RegExp(`You take over this role on codex:gpt-6.2-sol from ${old} \\(cursor:auto\\); the operator switched its model`));
  const run = runStatus(cfg, started.id);
  assert.equal(run.status, "running");
  assert.equal(run.instances.pm[0], moved.session);
  assert.deepEqual(run.failovers.map(({ role, from, to, reason, replaced }) => ({ role, from, to, reason, replaced })), [
    { role: "pm", from: "cursor:auto", to: "codex:gpt-6.2-sol", reason: "operator", replaced: old },
  ]);
});

test("a switch whose start fails leaves the live member and the run as they were", async (t) => {
  const { env, cfg } = await fixture(t);
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: fakeStart().start, models: MODELS, now: () => 1_000_000 });
  const failed = await failoverRole(cfg, started.id, started.session, "operator", { env, start: fakeStart(["codex"]).start, to: { harness: "codex", model: "gpt-6.2-sol" } });
  assert.equal(failed.status, "failed");
  assert.match(failed.detail, /cursor:auto: operator; codex:gpt-6.2-sol: codex is offline/);
  const run = runStatus(cfg, started.id);
  assert.equal(run.status, "running");
  assert.equal(run.instances.pm[0], started.session);
  assert.equal((run.failovers ?? []).length, 0);
});

test("a switch to the model the member already runs on is ignored", async (t) => {
  const { env, cfg } = await fixture(t);
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: fakeStart().start, models: MODELS, now: () => 1_000_000 });
  const same = await failoverRole(cfg, started.id, started.session, "operator", { env, start: fakeStart().start, to: { harness: "cursor", model: "auto" } });
  assert.deepEqual(same, { status: "ignored", detail: `${started.session} already runs on cursor:auto` });
});

test("the member check rejects an unknown harness or model, as the DOT parser does", async (t) => {
  const { cfg, env } = await fixture(t);
  await assert.rejects(validateMember("claude:not-a-model", cfg, env, MODELS), /unknown model "not-a-model" for claude/);
  await assert.rejects(validateMember("gemini:x", cfg, env, MODELS), /invalid member "gemini:x"/);
  await assert.rejects(validateMember("opencode:x", cfg, env, MODELS), /invalid member|not in TEMMO_PEERS/);
  assert.equal(await validateMember("codex:gpt-6.2-sol", cfg, env, MODELS), "codex:gpt-6.2-sol");
});

test("a switch needs a runner-owned run", async (t) => {
  const { env, cfg } = await fixture(t);
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: fakeStart().start, models: MODELS, now: () => 1_000_000 });
  await assert.rejects(switchRun(cfg, started.id, started.session, "codex:gpt-6.2-sol", { env }), /needs a runner-owned run/);
});
