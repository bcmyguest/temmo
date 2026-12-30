// When the cap ends the chain, the chain-end line names the cap — "3 replacements in a row reached their limit" —
// not "every fallback is at its limit": the cap, not the fallbacks' limits, is why nothing started, and a fallback
// that is free must not be described as limited. The known-reset form keeps the wait-for-you-until words of the
// plain chain end. Driven end to end through alertLimit; the cards and the chain are the code's own.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { alertLimit, readCard } from "../lib/limit-alert.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime();
const LIMIT = (resetsAt) => ({ window: "five_hour", windowName: "5-hour", resetsAt, wording: true, verified: true, source: "test" });
const FALLBACK = "opencode:opencode/deepseek-v4.1-flash-free";
const CLOCK = "\\d{2}:\\d{2}";

// The session labels, so a seeded registry record and a fake start name the same session.
const label = (raw) => createHash("sha256").update(raw).digest("hex").slice(0, 16);
const A = { peer: "claude", raw: "ccl-a", harness: "claude", model: "claude-opus-5-5" };
const B = { peer: "opencode", raw: "ccl-b", harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" };
const C = { peer: "cursor", raw: "ccl-c", harness: "cursor", model: "deepseek-v41-flash-1017-high" };
const D = { peer: "opencode", raw: "ccl-d", harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" };
async function setup(t) {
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
  const calls = [];
  const sent = [];
  // A counted fake start: each call takes the next queued session address; with an empty queue the test sees an
  // unexpected start as a failed one it can assert on.
  const start = async (_cfg, args) => {
    calls.push(args.harness);
    const next = queue.shift();
    return next ? { status: "started", detail: `${args.harness} started`, session: next } : { status: "failed", detail: "unexpected start" };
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
  return { cfg, queue, calls, sent, report, seed };
}

test("the cap ends the chain with the cap's line, posted once", async (t) => {
  const { queue, calls, sent, report, seed } = await setup(t);
  for (const session of [A, B, C, D]) seed(session);
  const t1 = NOW + 2 * 3600_000;
  const t2 = NOW + 4 * 3600_000;
  const t3 = NOW + 6 * 3600_000;
  queue.push(`opencode#${label(B.raw)}`);
  assert.equal((await report(A, "claude", NOW + 3600_000)).status, "started");
  queue.push(`cursor#${label(C.raw)}`);
  assert.equal((await report(B, "opencode", t1 + 3600_000, t1)).status, "started");
  queue.push(`opencode#${label(D.raw)}`);
  assert.equal((await report(C, "cursor", t2 + 3600_000, t2)).status, "started");
  assert.equal(calls.length, 3);
  const last = await report(D, "opencode", t3 + 3600_000, t3);
  assert.equal(last.status, "failed");
  assert.equal(calls.length, 3, "the cap leaves nothing to start");
  assert.equal((await report(D, "opencode", t3 + 3600_000, t3 + 60_000)).status, "failed");
  const lines = sent.filter((line) => /replacements in a row reached their limit/.test(line));
  assert.equal(lines.length, 1, "the chain end is posted once");
  assert.match(lines[0], new RegExp(`Usage limit: 3 replacements in a row reached their limit\\. opencode#${label(D.raw)} waits for you until ${CLOCK}, then continues\\.$`));
  assert.ok(!sent.some((line) => /every fallback is at its limit/.test(line)), "a capped chain does not say every fallback is limited");
});

test("the cap ends a chain with an unknown reset with the cap's line and no plan", async (t) => {
  const { cfg, queue, calls, sent, report, seed } = await setup(t);
  for (const session of [A, B, C, D]) seed(session);
  const t1 = NOW + 2 * 3600_000;
  const t2 = NOW + 4 * 3600_000;
  queue.push(`opencode#${label(B.raw)}`);
  assert.equal((await report(A, "claude", NOW + 3600_000)).status, "started");
  queue.push(`cursor#${label(C.raw)}`);
  assert.equal((await report(B, "opencode", t1 + 3600_000, t1)).status, "started");
  queue.push(`opencode#${label(D.raw)}`);
  assert.equal((await report(C, "cursor", t2 + 3600_000, t2)).status, "started");
  const last = await report(D, "opencode", null, t2 + 3600_000);
  assert.equal(last.status, "failed");
  assert.equal(calls.length, 3);
  const lines = sent.filter((line) => /replacements in a row reached their limit/.test(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^Usage limit: 3 replacements in a row reached their limit\\. opencode#${label(D.raw)} waits for you\\.$`));
  assert.equal(readCard(cfg, last.id).plan, undefined, "an unknown reset stores no plan");
});

test("a chain the cap did not end keeps every fallback's line", async (t) => {
  const { queue, sent, report, seed } = await setup(t);
  for (const session of [A, B, C]) seed(session);
  queue.push(`opencode#${label(B.raw)}`);
  await report(A, "claude", NOW + 3600_000);
  queue.push(`cursor#${label(C.raw)}`);
  const last = await report(B, "opencode", NOW + 7_200_000);
  assert.equal(last.status, "started");
  const end = await report(C, "cursor", NOW + 10_800_000);
  assert.equal(end.status, "failed");
  const lines = sent.filter((line) => /every fallback is at its limit/.test(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`waits for you until ${CLOCK}, then continues\\.$`));
  assert.ok(!sent.some((line) => /replacements in a row/.test(line)), "two replacements are below the cap");
});
