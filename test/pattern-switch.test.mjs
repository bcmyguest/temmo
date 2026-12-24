// The operator's model switch of a live pattern role (lib/pattern-member.ts switchMember, lib/pattern-runs.ts switchRole):
// the target is checked like a DOT member, a turn in flight is refused, and a switch moves the role and closes its old session.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createPatternMember } from "../lib/pattern-member.ts";
import { runStatus, startRun, switchRole, switchRunRole } from "../lib/pattern-runs.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const MODELS = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-6.2-sol"], cursor: ["auto", "deepseek-v41-flash-1017-high"] };
const TEAM = `digraph "duo" {
  pm [agent="cursor:auto", prompt="Plan."];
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
  startInFolder(home);
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex,cursor", TEMMO_PROJECT: "demo" }), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  return { env, cfg: loadConfig(env) };
}

// A start that hands out numbered sessions, refusing the harnesses in `down`.
function fakeStart(down = []) {
  const calls = [];
  const start = async (_cfg, options) => {
    calls.push(options);
    if (down.includes(options.harness)) return { status: "failed", detail: `${options.harness} is offline` };
    return { status: "started", session: `${options.harness}#${calls.length.toString(16).padStart(16, "0")}` };
  };
  return { calls, start };
}

// The member's seams over one project; `seen` records what the glue did (closes, saves).
function seamsFor(cfg, env, { start, sessions }) {
  const seen = { closed: [], saved: [], logs: [] };
  const seams = {
    env,
    now: Date.now,
    log: (line) => seen.logs.push(line),
    save: (s) => seen.saved.push(s.record.address),
    start: (options, patternRun) => start(null, { ...options, patternRun }),
    awaitQueued: async () => ({ status: "failed", detail: "no queue in this test" }),
    configs: new Map([[cfg.project, cfg]]),
    patternConfig: () => ({ ...cfg, peer: "operator", session: "" }),
    sessions,
    close: async (address) => { seen.closed.push(address); },
    advance: async () => ({}),
    cancel: async () => ({}),
    send: async () => ({ status: "queued" }),
    landRun: async () => ({ status: 0, stdout: "[]", stderr: "" }),
  };
  return { seams, seen };
}

async function startedDuo(t) {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const sessions = new Map([[started.session, { record: { address: started.session, project: "demo", status: "idle" } }]]);
  return { env, cfg, started, sessions, start: first.start, calls: first.calls };
}

test("a switch moves an idle live role to the chosen model: the brief carries over, the old session closes, the run records an operator failover", async (t) => {
  const { env, cfg, started, sessions, start, calls } = await startedDuo(t);
  const { seams, seen } = seamsFor(cfg, env, { start, sessions });
  const result = await createPatternMember(seams).switchMember("demo", started.id, started.session, "claude:claude-opus-5-5", MODELS);
  assert.equal(result.status, "replaced");
  assert.equal(result.label, "claude:claude-opus-5-5");
  const run = runStatus(cfg, started.id);
  assert.equal(run.instances.pm[0], result.session);
  assert.deepEqual(run.failovers.map(({ role, from, to, reason, replaced }) => ({ role, from, to, reason, replaced })), [
    { role: "pm", from: "cursor:auto", to: "claude:claude-opus-5-5", reason: "operator", replaced: started.session },
  ]);
  const takeover = calls.at(-1).prompt;
  assert.match(takeover, /You take over this role on claude:claude-opus-5-5 from cursor#.* \(cursor:auto\) by an operator's switch/);
  assert.match(takeover, /Plan\./);
  assert.deepEqual(seen.closed, [started.session]);
  assert.equal(sessions.get(started.session).replacedBy, result.session);
});

test("a switch while the role's turn is in flight is refused with a plain message and starts nothing", async (t) => {
  const { env, cfg, started, sessions, start, calls } = await startedDuo(t);
  sessions.get(started.session).record.status = "running";
  const { seams, seen } = seamsFor(cfg, env, { start, sessions });
  const before = calls.length;
  await assert.rejects(createPatternMember(seams).switchMember("demo", started.id, started.session, "claude:claude-opus-5-5", MODELS),
    { status: 409, message: /is in a turn; switch it once the turn ends/ });
  assert.equal(calls.length, before);
  assert.deepEqual(seen.closed, []);
  assert.equal(runStatus(cfg, started.id).failovers ?? null, null);
});

test("a switch names only a harness:model the lists offer, the same check a DOT member gets", async (t) => {
  const { env, cfg, started, sessions, start } = await startedDuo(t);
  const { seams } = seamsFor(cfg, env, { start, sessions });
  const member = createPatternMember(seams);
  await assert.rejects(member.switchMember("demo", started.id, started.session, "nonsense", MODELS), { status: 400, message: /invalid member/ });
  await assert.rejects(member.switchMember("demo", started.id, started.session, "claude:claude-nope", MODELS), { status: 400, message: /unknown model "claude-nope" for claude/ });
  await assert.rejects(member.switchMember("demo", started.id, started.session, "claude", MODELS), { status: 400, message: /name a model as harness:model/ });
  await assert.rejects(member.switchMember("demo", started.id, started.session, "cursor:auto", MODELS), { status: 400, message: /already runs on cursor:auto/ });
  assert.equal(runStatus(cfg, started.id).failovers ?? null, null);
});

test("a switch that does not start leaves the role and the run as they were", async (t) => {
  const { env, cfg, started, sessions } = await startedDuo(t);
  const offline = fakeStart(["claude"]);
  const { seams, seen } = seamsFor(cfg, env, { start: offline.start, sessions });
  await assert.rejects(createPatternMember(seams).switchMember("demo", started.id, started.session, "claude:claude-opus-5-5", MODELS),
    { status: 409, message: /^could not switch cursor#[0-9a-f]+: claude:claude-opus-5-5: claude is offline$/ });
  const run = runStatus(cfg, started.id);
  assert.equal(run.status, "running");
  assert.equal(run.instances.pm[0], started.session);
  assert.deepEqual(seen.closed, []);
});

test("a switch of a session that holds no live role is ignored, and a run that is not on the runner cannot switch", async (t) => {
  const { env, cfg, started, start } = await startedDuo(t);
  const direct = await switchRole(cfg, started.id, "claude#ffff000000000000", { harness: "claude", model: "claude-opus-5-5" }, { env, start });
  assert.deepEqual(direct, { status: "ignored", detail: `claude#ffff000000000000 holds no live role of run ${started.id}` });
  // A run begun without the runner has no runner to switch it.
  await assert.rejects(switchRunRole(cfg, started.id, started.session, "claude:claude-opus-5-5", env), { status: 400, message: /only a runner run switches models/ });
});

test("when a turn starts on the old session while its replacement comes up, the old session closes only once that turn ends", async (t) => {
  const { env, cfg, started, sessions, start } = await startedDuo(t);
  const racing = async (cfgArg, options) => {
    sessions.get(started.session).record.status = "running";
    return start(cfgArg, options);
  };
  const { seams, seen } = seamsFor(cfg, env, { start: racing, sessions });
  const result = await createPatternMember(seams).switchMember("demo", started.id, started.session, "claude:claude-opus-5-5", MODELS);
  assert.equal(result.status, "replaced");
  assert.deepEqual(seen.closed, []);
  assert.equal(seen.logs.some((line) => /is in a turn; it closes when the turn ends/.test(line)), true);
  sessions.get(started.session).record.status = "idle";
  for (let i = 0; i < 40 && seen.closed.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(seen.closed, [started.session]);
});
