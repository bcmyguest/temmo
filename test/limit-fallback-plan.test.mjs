// The "replace" action's failure ends (fallbackEnd in lib/limit-wait.ts): when no replacement started and the
// card's reset is known, the automatic wait plan is stored on the card releaseAuto just skipped — the tick honours
// plan.auto there — and the line says when the agent continues. Everything is driven through alertLimit: the cards,
// the chain and the skips are the code's own, never hand-written.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { alertLimit, readCard } from "../lib/limit-alert.ts";
import { CONTINUE_MESSAGE, runLimitPlans } from "../lib/limit-plan-tick.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const LIMIT = (resetsAt) => ({ window: "five_hour", windowName: "5-hour", resetsAt, wording: true, verified: true, source: "test" });
const FALLBACK = "opencode:opencode/deepseek-v4.1-flash-free";
const CLOCK = "\\d{2}:\\d{2}";

// The session labels, so a seeded registry record and a fake start name the same session.
const label = (raw) => createHash("sha256").update(raw).digest("hex").slice(0, 16);
const A = { peer: "claude", raw: "fbp-a", harness: "claude", model: "claude-opus-5-5" };
const B = { peer: "opencode", raw: "fbp-b", harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" };
const C = { peer: "cursor", raw: "fbp-c", harness: "cursor", model: "deepseek-v41-flash-1017-high" };

async function setup(t, startResult) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, {
    peer: "claude", HOME: tempDir(t, "temmo-home-"), XDG_CONFIG_HOME: startInFolder(tempDir(t, "temmo-start-place-")),
    // An empty dir on PATH: the counted fake start stands in for every agent CLI, so nothing real can be reached.
    PATH: tempDir(t, "temmo-path-"),
    TEMMO_PEERS: "claude,codex,cursor,opencode",
  });
  const cfg = loadConfig(env);
  const queue = [];
  const sent = [];
  // A counted fake start: each call takes the next queued session address; with an empty queue it answers startResult.
  const start = async (_cfg, args) => {
    const next = queue.shift();
    return next ? { status: "started", detail: `${args.harness} started`, session: next } : startResult ?? { status: "failed", detail: "unexpected start" };
  };
  const send = async (...args) => { sent.push(args[2]); };
  const report = async (session, harness, resetsAt, now = NOW) => alertLimit({ ...cfg, peer: session.peer, session: label(session.raw) }, {
    harness, limit: LIMIT(resetsAt), env, now, auto: true, start, send, fallback: FALLBACK, listed: async () => ({}), available: () => ["claude", "cursor", "opencode"],
  });
  // A registry record, so the card the limit writes names the session's model.
  const cwd = tempDir(t, "temmo-cwd-");
  const seed = (session) => {
    const dir = join(cfg.stateDir, cfg.project, "registry");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${session.peer}#${label(session.raw)}.json`), JSON.stringify({ id: `${session.peer}#${label(session.raw)}`, sessionId: session.raw, harness: session.harness, model: session.model, cwd }));
  };
  return { env, cfg, queue, sent, report, seed };
}

const tick = async (s, card, address) => {
  const bodies = [];
  const run = await runLimitPlans({ env: s.env, now: card.plan.dueAt + 1, projects: [s.cfg], deps: {
    send: async (_cfg, _target, body) => { bodies.push(body); }, owned: () => ({}), sessions: () => [{ id: address }],
  } });
  return { run, bodies };
};

test("replace: a fallback that did not start stores the plan and the line says when the agent continues", async (t) => {
  const s = await setup(t, { status: "failed", detail: "no sandbox for it" });
  const result = await s.report(A, "claude", NOW + 3_600_000);
  assert.equal(result.status, "failed");
  const card = readCard(s.cfg, result.id);
  assert.equal(card.skipped, true, "the window released as today");
  assert.equal(card.plan.auto, true);
  assert.equal(card.plan.dueAt, NOW + 3_600_000 + 60_000);
  const line = s.sent.find((l) => /fallback did not start/.test(l));
  assert.match(line, new RegExp(`fallback did not start \\(no sandbox for it\\)\\. Continues at ${CLOCK}\\.$`));
  // The stored plan is carried out after the reset, on the skipped card the tick honours.
  const { run, bodies } = await tick(s, card, `claude#${label("fbp-a")}`);
  assert.deepEqual(run.sent, [`claude#${label("fbp-a")}`]);
  assert.ok(bodies.includes(CONTINUE_MESSAGE));
});

test("replace: every fallback at its limit stores the plan and the line says when the agent continues", async (t) => {
  const s = await setup(t);
  for (const session of [A, B, C]) s.seed(session);
  s.queue.push(`opencode#${label(B.raw)}`);
  assert.equal((await s.report(A, "claude", NOW + 3_600_000)).status, "started");
  s.queue.push(`cursor#${label(C.raw)}`);
  assert.equal((await s.report(B, "opencode", NOW + 7_200_000)).status, "started");
  const last = await s.report(C, "cursor", NOW + 10_800_000);
  assert.equal(last.status, "failed");
  const line = s.sent.find((l) => /every fallback is at its limit/.test(l));
  assert.match(line, new RegExp(`continues at ${CLOCK}\\.$`));
  assert.doesNotMatch(line, /waits for you/);
  const card = readCard(s.cfg, last.id);
  assert.equal(card.skipped, true);
  assert.equal(card.plan.auto, true);
  assert.equal(card.plan.dueAt, NOW + 10_800_000 + 60_000);
  const { run, bodies } = await tick(s, card, `cursor#${label("fbp-c")}`);
  assert.deepEqual(run.sent, [`cursor#${label("fbp-c")}`]);
  assert.ok(bodies.includes(CONTINUE_MESSAGE));
});

test("replace: an unknown reset keeps the old line and stores no plan", async (t) => {
  const s = await setup(t, { status: "failed", detail: "no sandbox for it" });
  const result = await s.report(A, "claude", null);
  assert.equal(result.status, "failed");
  assert.equal(readCard(s.cfg, result.id).plan, undefined);
  assert.ok(s.sent.some((l) => /fallback did not start \(no sandbox for it\)\.$/.test(l)));
});
