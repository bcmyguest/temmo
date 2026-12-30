// Real OpenCode cards store "model": "", so a chain entry read from one never matched "this harness:model is
// still limited" and a model that is still limited could be started again. walkChain now takes the model of an
// empty-model card from the starter card's `chosen` label (harness:model): the option that started that session.
// The last test drives a report end to end with a registry record that carries no model.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { alertLimit, readCard, WAIT_LABEL } from "../lib/limit-alert.ts";
import { autoPlan, isLimited, walkChain } from "../lib/limit-chain.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime();
const LIMIT = (resetsAt) => ({ window: "five_hour", windowName: "5-hour", resetsAt, wording: true, verified: true, source: "test" });
const FALLBACK = "opencode:opencode/deepseek-v4.1-flash-free";
const OPENCODE_MODEL = "opencode/deepseek-v4.1-flash-free";
const CLOCK = "\\d{2}:\\d{2}";

// The session labels, so a seeded registry record and a fake start name the same session.
const label = (raw) => createHash("sha256").update(raw).digest("hex").slice(0, 16);
const A = { peer: "claude", raw: "cem-a", harness: "claude", model: "claude-opus-5-5" };
// The registry record carries no model: the card the limit writes stores "" like a real OpenCode card.
const B = { peer: "opencode", raw: "cem-b", harness: "opencode", model: "" };
const C = { peer: "cursor", raw: "cem-c", harness: "cursor", model: "deepseek-v41-flash-1017-high" };

const card = (over) => ({ id: "x", harness: "claude", model: "claude-opus-5-5", at: NOW, expiresAt: NOW + 3600_000, resetsAt: NOW + 3600_000, windowName: null, wording: false, replacements: [], sessions: [], ...over });
test("an empty-model card takes its model from the starter card's chosen label", () => {
  const cards = [
    card({ id: "starter", sessions: [{ peer: "claude", session: "p" }], replacedBy: ["opencode#q"], chosen: FALLBACK }),
    card({ id: "empty", harness: "opencode", model: "", resetsAt: NOW + 7200_000, sessions: [{ peer: "opencode", session: "q" }], replacedBy: ["cursor#r"], chosen: "cursor:deepseek-v41-flash-1017-high" }),
  ];
  const chain = walkChain("cursor#r", cards, NOW);
  assert.ok(chain.entries.some((entry) => entry.harness === "opencode" && entry.model === OPENCODE_MODEL && entry.retryAt === NOW + 7200_000), "the empty model resolved to the chosen model");
  assert.equal(isLimited(chain, { harness: "opencode", model: OPENCODE_MODEL }, NOW), true);
  assert.equal(isLimited(chain, { harness: "opencode", model: "opencode/deepseek-v4-1-pro" }, NOW), false);
});

test("autoPlan skips the option the resolved entry still limits", () => {
  const cards = [
    card({ id: "starter", sessions: [{ peer: "claude", session: "p" }], replacedBy: ["opencode#q"], chosen: FALLBACK }),
    card({ id: "empty", harness: "opencode", model: "", resetsAt: NOW + 7200_000, sessions: [{ peer: "opencode", session: "q" }] }),
  ];
  const chain = walkChain("opencode#q", cards, NOW);
  const options = [{ label: FALLBACK, harness: "opencode", model: OPENCODE_MODEL }];
  assert.deepEqual(autoPlan(chain, options, NOW), { open: [], blocked: true, until: NOW + 7200_000 });
});

test("a chosen label without harness:model leaves the empty model empty", () => {
  const cards = [
    card({ id: "starter", sessions: [{ peer: "claude", session: "p" }], replacedBy: ["opencode#q"], chosen: WAIT_LABEL }),
    card({ id: "empty", harness: "opencode", model: "", sessions: [{ peer: "opencode", session: "q" }] }),
  ];
  const chain = walkChain("opencode#q", cards, NOW);
  assert.equal(chain.entries.find((entry) => entry.harness === "opencode")?.model, "");
  assert.equal(isLimited(chain, { harness: "opencode", model: OPENCODE_MODEL }, NOW), false);
});

test("a report whose session card stores no model still limits the model it ran", async (t) => {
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
  const start = async (_cfg, args) => {
    calls.push(args.harness);
    const next = queue.shift();
    return next ? { status: "started", detail: `${args.harness} started`, session: next } : { status: "failed", detail: "unexpected start" };
  };
  const send = async (...args) => { sent.push(args[2]); };
  const report = async (session, harness, resetsAt, now = NOW) => alertLimit({ ...cfg, peer: session.peer, session: label(session.raw) }, {
    harness, limit: LIMIT(resetsAt), env, now, auto: true, start, send, fallback: FALLBACK, listed: async () => ({}), available: () => ["claude", "cursor", "opencode"],
  });
  const cwd = tempDir(t, "temmo-cwd-");
  const seed = (session) => {
    const dir = join(cfg.stateDir, cfg.project, "registry");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${session.peer}#${label(session.raw)}.json`), JSON.stringify({ id: `${session.peer}#${label(session.raw)}`, sessionId: session.raw, harness: session.harness, model: session.model, cwd }));
  };
  for (const session of [A, B, C]) seed(session);
  queue.push(`opencode#${label(B.raw)}`);
  assert.equal((await report(A, "claude", NOW + 3_600_000)).status, "started");
  queue.push(`cursor#${label(C.raw)}`);
  const bReport = await report(B, "opencode", NOW + 7_200_000);
  assert.equal(bReport.status, "started");
  assert.equal(readCard(cfg, bReport.id).model, "", "the card stores no model, like a real OpenCode card");
  const last = await report(C, "cursor", NOW + 10_800_000);
  assert.equal(last.status, "failed");
  assert.equal(calls.length, 2, "the still-limited opencode model is skipped: no start was attempted");
  const lines = sent.filter((line) => /every fallback is at its limit/.test(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`waits for you until ${CLOCK}, then continues\\.$`));
  assert.ok(lines[0].includes(`cursor#${label(C.raw)}`));
  const card = readCard(cfg, last.id);
  assert.equal(card.plan.auto, true);
  assert.equal(card.plan.dueAt, NOW + 10_800_000 + 60_000);
});
