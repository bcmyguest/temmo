import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { alertLimit, chooseLimit } from "../lib/limit-alert.ts";
import { CHAIN_MAX, UNKNOWN_RESET_MS, autoPlan, isLimited, walkChain } from "../lib/limit-chain.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const LIMIT = (resetsAt) => ({ window: "five_hour", windowName: "5-hour", resetsAt, wording: true, verified: true, source: "test" });
const FALLBACK = "opencode:opencode/deepseek-v4.1-flash-free";
const CURSOR = "cursor:deepseek-v41-flash-1017-high";

// The session labels, so a seeded registry record and a fake start name the same session.
const label = (raw) => createHash("sha256").update(raw).digest("hex").slice(0, 16);
const A = { peer: "claude", raw: "limit-a", harness: "claude", model: "claude-opus-5-5" };
const B = { peer: "opencode", raw: "limit-b", harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" };
const C = { peer: "cursor", raw: "limit-c", harness: "cursor", model: "deepseek-v41-flash-1017-high" };
const D = { peer: "opencode", raw: "limit-d", harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" };
const E = { peer: "claude", raw: "limit-e", harness: "claude", model: "claude-opus-5-5" };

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
  const report = async (session, harness, resetsAt, now = NOW, auto = true) => alertLimit({ ...cfg, peer: session.peer, session: label(session.raw) }, {
    harness, limit: LIMIT(resetsAt), env, now, auto, start, send, fallback: FALLBACK, listed: async () => ({}), available: () => ["claude", "cursor", "opencode"],
  });
  // A registry record, so the card the limit writes names the session's model.
  const cwd = tempDir(t, "temmo-cwd-");
  const seed = (session) => {
    const dir = join(cfg.stateDir, cfg.project, "registry");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${session.peer}#${label(session.raw)}.json`), JSON.stringify({ id: `${session.peer}#${label(session.raw)}`, sessionId: session.raw, harness: session.harness, model: session.model, cwd }));
  };
  return { env, cfg, queue, calls, sent, report, seed, start };
}
test("walkChain ends a cycle of cards that replaced each other", () => {
  const cards = [
    { id: "x", harness: "claude", model: "claude-opus-5-5", at: NOW, expiresAt: NOW + 3600_000, resetsAt: NOW + 3600_000, windowName: null, wording: false, replacements: [], sessions: [{ peer: "claude", session: "p" }], replacedBy: ["opencode#q"] },
    { id: "y", harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", at: NOW, expiresAt: NOW + 3600_000, resetsAt: NOW + 3600_000, windowName: null, wording: false, replacements: [], sessions: [{ peer: "opencode", session: "q" }], replacedBy: ["claude#p"] },
  ];
  const chain = walkChain("opencode#q", cards, NOW);
  assert.equal(chain.entries.length, 2);
  assert.equal(chain.replacements, 1);
});

test("walkChain ends a card that replaced itself and skips damaged cards", () => {
  const cards = [
    null,
    { id: "s", harness: "claude", model: "m", sessions: [{ peer: "claude", session: "z" }], replacedBy: ["claude#z"] },
    { id: "d", harness: "codex", sessions: null, replacedBy: 42 },
    { id: "f", harness: "cursor", sessions: [{ peer: 5 }], replacedBy: "claude#z" },
  ];
  const chain = walkChain("claude#z", cards, NOW);
  assert.equal(chain.entries.length, 1);
  assert.equal(chain.replacements, 0);
});

test("a card with no reset time is retried UNKNOWN_RESET_MS after its report", () => {
  const cards = [{ id: "u", harness: "claude", model: "claude-opus-5-5", at: NOW - 1000, resetsAt: null, sessions: [{ peer: "claude", session: "u" }], replacements: [] }];
  const chain = walkChain("claude#u", cards, NOW);
  assert.equal(chain.entries.length, 1);
  assert.equal(chain.entries[0].retryAt, NOW - 1000 + UNKNOWN_RESET_MS);
});

test("an account-harness entry limits every model; a model entry limits only its model", () => {
  const chain = { replacements: 0, entries: [
    { harness: "claude", model: "claude-opus-5-5", retryAt: NOW + 3600_000 },
    { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", retryAt: NOW + 3600_000 },
  ] };
  assert.equal(isLimited(chain, { harness: "claude", model: "claude-sonnet-5-5" }, NOW), true);
  assert.equal(isLimited(chain, { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" }, NOW), true);
  assert.equal(isLimited(chain, { harness: "opencode", model: "opencode/deepseek-v4-1-pro" }, NOW), false);
  assert.equal(isLimited(chain, { harness: "cursor", model: "deepseek-v41-flash-1017-high" }, NOW), false);
});

test("an expired entry no longer limits", () => {
  const chain = { replacements: 0, entries: [{ harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", retryAt: NOW - 1 }] };
  assert.equal(isLimited(chain, { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" }, NOW), false);
});

test("autoPlan skips limited options and stops at the cap of CHAIN_MAX", () => {
  assert.equal(CHAIN_MAX, 3);
  const options = [{ label: FALLBACK, harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" }];
  const limited = { replacements: 1, entries: [{ harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", retryAt: NOW + 3600_000 }] };
  assert.deepEqual(autoPlan(limited, options, NOW), { open: [], blocked: true, until: NOW + 3600_000 });
  assert.deepEqual(autoPlan({ replacements: CHAIN_MAX, entries: [] }, options, NOW), { open: [], blocked: true, until: Number.MAX_SAFE_INTEGER });
  const passed = { replacements: 1, entries: [{ harness: "opencode", model: "opencode/deepseek-v4.1-flash-free", retryAt: NOW - 1 }] };
  assert.deepEqual(autoPlan(passed, options, NOW), { open: options, blocked: false, until: Number.MAX_SAFE_INTEGER });
});

// On 2026-12-24 two limited agents replaced each other 56 times in 45 minutes: every report re-offered a fallback
// the chain had already shown at its limit. The chain now skips those, so the run stops and says so once.
test("two limited agents stop replacing each other and the chain end is posted once", async (t) => {
  const { queue, calls, sent, report, seed } = await setup(t);
  for (const s of [A, B, C]) seed(s);
  queue.push(`opencode#${label(B.raw)}`);
  assert.equal((await report(A, "claude", NOW + 3600_000)).status, "started");
  queue.push(`cursor#${label(C.raw)}`);
  assert.equal((await report(B, "opencode", NOW + 7200_000)).status, "started");
  let last;
  for (let i = 0; i < 60; i++) last = await report(C, "cursor", NOW + 10800_000);
  assert.deepEqual(calls, ["opencode", "cursor"]);
  assert.equal(last.status, "failed");
  const lines = sent.filter((line) => /every fallback is at its limit/.test(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /waits for you/);
  assert.ok(lines[0].includes(`cursor#${label(C.raw)}`));
});

test("a fallback the chain skipped starts again once its reset passed", async (t) => {
  const { queue, calls, report, seed } = await setup(t);
  for (const s of [A, B, C]) seed(s);
  queue.push(`opencode#${label(B.raw)}`);
  await report(A, "claude", NOW + 3600_000);
  queue.push(`cursor#${label(C.raw)}`);
  await report(B, "opencode", NOW + 7200_000);
  assert.equal((await report(C, "cursor", NOW + 10800_000)).status, "failed");
  queue.push("opencode#aaaaaaaaaaaaaaaa");
  const resumed = await report(C, "cursor", NOW + 10800_000, NOW + 2.5 * 3600_000);
  assert.equal(resumed.status, "started");
  assert.deepEqual(calls, ["opencode", "cursor", "opencode"]);
});

test("at most CHAIN_MAX automatic replacements run per chain, posted once", async (t) => {
  const { queue, calls, sent, report, seed } = await setup(t);
  for (const s of [A, B, C, D]) seed(s);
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
  assert.equal((await report(D, "opencode", t3 + 3600_000, t3)).status, "failed");
  assert.equal((await report(D, "opencode", t3 + 3600_000, t3 + 60_000)).status, "failed");
  assert.equal(calls.length, 3);
  const lines = sent.filter((line) => /3 replacements in a row reached their limit/.test(line));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(`opencode#${label(D.raw)}`));
});

test("another session's chain does not limit this session's fallback", async (t) => {
  const { queue, calls, report, seed } = await setup(t);
  for (const s of [A, B, C, E]) seed(s);
  queue.push(`opencode#${label(B.raw)}`);
  await report(A, "claude", NOW + 3600_000);
  queue.push(`cursor#${label(C.raw)}`);
  await report(B, "opencode", NOW + 7200_000);
  assert.equal((await report(C, "cursor", NOW + 10800_000)).status, "failed");
  queue.push("opencode#eeeeeeeeeeeeeeee");
  assert.equal((await report(E, "claude", NOW + 3600_000)).status, "started");
  // A chain-leaking plan would skip the free model because B's opencode limit is live and start Cursor instead.
  assert.equal(calls.at(-1), "opencode");
});

test("a manual operator pick is never blocked by the chain", async (t) => {
  const { cfg, env, queue, calls, report, seed, start } = await setup(t);
  for (const s of [A, B, C]) seed(s);
  queue.push(`opencode#${label(B.raw)}`);
  await report(A, "claude", NOW + 3600_000);
  queue.push(`cursor#${label(C.raw)}`);
  await report(B, "opencode", NOW + 7200_000);
  assert.equal((await report(C, "cursor", NOW + 10800_000)).status, "failed");
  const asked = await report(C, "cursor", NOW + 10800_000, NOW, false);
  assert.equal(asked.status, "sent");
  queue.push("opencode#bbbbbbbbbbbbbbbb");
  const picked = await chooseLimit({ ...cfg, peer: C.peer, session: label(C.raw) }, {
    id: asked.id, label: FALLBACK, start, env, now: NOW, listed: async () => ({}), available: () => ["claude", "cursor", "opencode"],
  });
  assert.equal(picked.status, "started");
  assert.equal(calls.at(-1), "opencode");
});
