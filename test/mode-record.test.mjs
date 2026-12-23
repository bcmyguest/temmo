// How a manual mode, the away policy and terminal prompts resolve to one AFK mode, on one machine and across two.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEvent, parseWireEnvelope } from "../lib/agui.ts";
import { runCli } from "../lib/cli.ts";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { claimInbox } from "../lib/messaging.ts";
import { explainMode, mergeRecords, parseMode, readRecord } from "../lib/mode-record.ts";
import { currentMode, currentModeKnown, projectMode, publishAfk, publishMode, storedMode, takeModeNote } from "../lib/mode.ts";
import { waitForOperatorReply } from "../lib/operator.ts";
import { noteTerminalPrompt } from "../lib/presence.ts";
import { afkLabel, afkReason, afkSource, awayChoice } from "../web/lib/afk-state.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const MIN = 60_000;
const T = Date.now() - 24 * 60 * MIN;
const off = { mode: "off", ts: 0 };
const shown = (record, now) => { const { mode, why } = explainMode(record, now); return [mode.mode, mode.scope, why]; };

test("a terminal prompt means present until the idle period ends, then the away policy applies", () => {
  const seen = { ...off, prompt: T };
  assert.deepEqual(shown(seen, T + 10 * MIN - 1), ["off", undefined, "present"]);
  assert.deepEqual(shown(seen, T + 10 * MIN), ["on", undefined, "idle"], "10 minutes and mode on by default, never auto");
  const chosen = { ...seen, away: { mode: "auto", scope: "choices", idle: 30, ts: 1 } };
  assert.deepEqual(shown(chosen, T + 29 * MIN), ["off", undefined, "present"]);
  assert.deepEqual(shown(chosen, T + 30 * MIN), ["auto", "choices", "idle"]);
});

test("a manual mode wins over any prompt until cleared, and stands when no prompt was ever seen", () => {
  for (const mode of ["off", "on", "quiet"]) {
    assert.deepEqual(shown({ mode, ts: 5, prompt: T }, T + 1), [mode, undefined, "manual"]);
    assert.deepEqual(shown({ mode, ts: 5, prompt: T }, T + 60 * MIN), [mode, undefined, "manual"]);
    assert.deepEqual(shown({ mode, ts: 5, clear: true }, T), [mode, undefined, "no-signal"]);
  }
  assert.deepEqual(shown({ mode: "quiet", ts: 5, clear: true, prompt: T }, T + 1), ["off", undefined, "present"]);
  assert.deepEqual(shown(off, T), ["off", undefined, "no-signal"]);
});

test("records merge the same way in any order, each part by its newest time", () => {
  const parts = [{ mode: "quiet", ts: 9, clear: true }, { mode: "on", ts: 5, away: { mode: "quiet", idle: 20, ts: 3 } }, { ...off, prompt: 7 }, { ...off, prompt: 4, away: { mode: "on", idle: 5, ts: 2 } }];
  const want = { mode: "quiet", ts: 9, clear: true, away: { mode: "quiet", idle: 20, ts: 3 }, prompt: 7 };
  assert.deepEqual(parts.reduce(mergeRecords, null), want);
  assert.deepEqual(parts.toReversed().reduce(mergeRecords, null), want);
});

test("a malformed away policy or a prompt from a clock far ahead is dropped, the mode kept", () => {
  assert.deepEqual(readRecord({ mode: "on", ts: 1, away: { mode: "off", idle: 10, ts: 1 }, prompt: Date.now() + 60 * MIN }), { mode: "on", ts: 1 });
  assert.deepEqual(readRecord({ mode: "on", ts: 1, away: { mode: "auto", scope: "x", idle: 10, ts: 1 } }).away, { mode: "auto", scope: "risky", ts: 1, idle: 10 });
  assert.equal(readRecord({ mode: "away", ts: 1, prompt: 5 }), null);
});

// Two machines share the bus and nothing else.
async function machines(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const on = (name) => {
    const env = peerEnv(fake, { peer: "alice", stateDir: tempDir(t, `temmo-${name}-`), XDG_CONFIG_HOME: tempDir(t, `temmo-${name}-cfg-`) });
    return { env, cfg: loadConfig({ ...env, TEMMO_SESSION: "aabbccddeeff0123" }) };
  };
  return { fake, a: on("a"), b: on("b") };
}

test("the newest terminal prompt on any machine wins, and a cleared override reaches both", async (t) => {
  const { a, b } = await machines(t);
  const now = Date.now();
  await (await noteTerminalPrompt(a.env, { now: now - 60 * MIN })).sent;
  assert.equal((await currentMode(b.cfg)).mode, "on", "idle for an hour everywhere: away");
  await (await noteTerminalPrompt(b.env, { now })).sent;
  assert.equal(storedMode(b.cfg).mode, "off");
  await claimInbox(a.cfg);
  assert.equal(storedMode(a.cfg).mode, "off", "machine a learns of the prompt on b");

  await publishMode([a.cfg], "quiet", { now: now + 1 });
  await claimInbox(b.cfg);
  assert.equal(storedMode(b.cfg).mode, "quiet", "the override beats the prompt typed a moment ago");
  await publishAfk([b.cfg], { clear: true }, { now: now + 2 });
  await claimInbox(a.cfg);
  assert.equal(storedMode(a.cfg).mode, "off");
});

test("prompts are kept here and shared once per half idle period, untitled", async (t) => {
  const { fake, a } = await machines(t);
  const now = Date.now();
  const type = async (at) => (await noteTerminalPrompt(a.env, { now: at })).sent;
  const first = now - 5 * MIN;
  for (const at of [first, first + MIN, now - 1000]) await type(at);
  assert.equal(fake.state.publishes.length, 1);
  assert.equal(projectMode(a.cfg).prompt, now - 1000);
  await type(now);
  assert.deepEqual(fake.state.publishes.map((p) => parseMode(p.message).prompt), [first, now]);
  assert.ok(fake.state.publishes.every((p) => !p.title), "nothing for the operator to read");
  const wire = parseWireEnvelope(fake.state.publishes[0].message);
  assert.deepEqual([wire.mode, wire.ts, wire.clear], ["off", 1, true], "a version without detection must not read it as off set now");
});

test("a shared prompt carries a mode held on another machine, and its time", async (t) => {
  const { fake, a } = await machines(t);
  const ts = Date.now() - MIN;
  fake.inject(broadcastTopic("demo"), JSON.stringify({ v: 1, kind: "mode", from: "operator", mode: "quiet", ts }));
  await (await noteTerminalPrompt(a.env)).sent;
  const { mode, ts: held, clear } = parseMode(fake.state.publishes.at(-1).message);
  assert.deepEqual([mode, held, clear], ["quiet", ts, undefined]);
});

test("a failed read uses what this machine recorded, and is unknown with no record", async (t) => {
  const { fake, a, b } = await machines(t);
  await (await noteTerminalPrompt(a.env)).sent;
  fake.state.limitNext = 2;
  assert.equal(await currentModeKnown(b.cfg), null);
  assert.equal((await currentModeKnown(a.cfg)).mode, "off");
});

test("a detected mode is announced when it changes, not on every prompt", async (t) => {
  const { a } = await machines(t);
  const now = Date.now();
  const type = async (at) => (await noteTerminalPrompt(a.env, { now: at })).sent;
  await type(now - 60 * MIN);
  assert.match(await takeModeNote(a.cfg), /AFK mode is ON/);
  await type(now - 30 * MIN);
  assert.equal(await takeModeNote(a.cfg), "", "still away");
  await type(now - 1000);
  assert.match(await takeModeNote(a.cfg), /AFK mode is OFF/);
  await type(now);
  assert.equal(await takeModeNote(a.cfg), "");
});

test("temmo afk clear, away and idle set the parts, and the mode line shows the last prompt", async (t) => {
  const { a } = await machines(t);
  let out = "";
  let err = "";
  const io = { env: a.env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } } };
  const run = async (...args) => { out = ""; err = ""; return [await runCli(["afk", ...args], io), out || err]; };
  await (await noteTerminalPrompt(a.env, { now: Date.now() - 30 * MIN })).sent;
  assert.deepEqual(await run("off"), [0, "afk off: demo\n"]);
  assert.deepEqual(await run(), [0, "demo\toff\n"]);
  assert.deepEqual(await run("away", "auto", "all"), [0, "afk away auto all: demo\n"]);
  assert.deepEqual(await run("clear"), [0, "afk clear: demo\n"]);
  assert.match((await run())[1], /^demo\tauto all\tlast terminal prompt \d{4}-/);
  assert.deepEqual(await run("idle", "60"), [0, "afk idle 60: demo\n"]);
  assert.match((await run())[1], /^demo\toff\tlast terminal prompt/);
  assert.deepEqual(projectMode(a.cfg).away.mode, "auto", "the idle period leaves the away mode");
  for (const bad of [["idle", "0"], ["idle"], ["away", "off"], ["away", "on", "all"], ["clear", "x"]]) assert.equal((await run(...bad))[0], 1, bad.join(" "));
});

test("the UI state carries the resolved mode, why, and the away setting, and its actions change them", async (t) => {
  const { a, fake } = await machines(t);
  const cfg = loadConfig({ ...a.env, TEMMO_PEER: "operator" });
  const prompt = Date.now() - 30 * MIN;
  await (await noteTerminalPrompt(a.env, { now: prompt })).sent;
  const ui = createUi({ cfg, env: a.env });
  t.after(() => ui.close());
  const state = async () => {
    const reader = ui.events(new Request("http://127.0.0.1:8795/api/events")).body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    try {
      for (;;) {
        text += (await reader.read()).value;
        for (const block of text.split("\n\n").slice(0, -1)) {
          const snapshot = block.startsWith("data: ") && parseEvent(block.slice(6))?.snapshot;
          if (snapshot) return [snapshot.mode, snapshot.afkScope, snapshot.afk];
        }
      }
    } finally { await reader.cancel(); }
  };
  const post = (body) => ui.handle(new Request("http://127.0.0.1:8795/api/afk", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:8795" }, body: JSON.stringify(body) }), "afk");
  assert.deepEqual(await state(), ["on", undefined, { why: "idle", away: { mode: "on", idle: 10 }, promptAt: prompt }]);
  assert.equal((await post({ away: { mode: "auto", scope: "choices", idle: 20 } })).status, 201);
  assert.deepEqual(await state(), ["auto", "choices", { why: "idle", away: { mode: "auto", scope: "choices", idle: 20 }, promptAt: prompt }]);
  assert.equal((await post({ mode: "off" })).status, 201);
  assert.deepEqual((await state())[2].why, "manual");
  assert.equal((await post({ clear: true })).status, 201);
  assert.deepEqual((await state()).slice(0, 2), ["auto", "choices"]);
  const sent = fake.state.publishes.length;
  for (const away of [{ mode: "off", idle: 10 }, { mode: "on", idle: 0 }, { mode: "on", scope: "all", idle: 10 }, null]) assert.equal((await post({ away })).status, 400);
  assert.equal(fake.state.publishes.length, sent);
});

test("the sidebar control words each state and maps it to its choices", () => {
  const away = { mode: "quiet", idle: 10 };
  const now = T + 12 * MIN;
  assert.equal(afkLabel("off", undefined, { why: "present", away }), "Present");
  assert.equal(afkLabel("off", undefined, { why: "no-signal", away }), "AFK off", "no signal is no claim that the operator is there");
  assert.equal(afkLabel("auto", "all", { why: "idle", away }), "Away, auto all");
  assert.equal(afkReason({ why: "idle", away, promptAt: T }, now), "Last terminal prompt 12 min ago");
  assert.deepEqual(["off", "on"].map((mode) => afkSource(mode, { why: "manual", away })), ["present", "away"]);
  assert.equal(afkSource("on", { why: "idle", away }), "automatic");
  assert.deepEqual(awayChoice("auto", "all", { why: "manual", away }), { mode: "auto", scope: "all", idle: 10 }, "a held mode shows its own");
  assert.deepEqual(awayChoice("off", undefined, { why: "present", away }), away);
});

test("a terminal prompt ends a phone wait only when no mode is held by hand", async (t) => {
  for (const [held, status] of [[true, "timeout"], [false, "afk-off"]]) {
    const { a, b } = await machines(t);
    const now = Date.now();
    await (await noteTerminalPrompt(a.env, { now: now - 60 * MIN })).sent;
    if (held) await publishMode([a.cfg], "on", { now: now - 30 * MIN });
    const base = await currentModeKnown(a.cfg);
    assert.equal(base.mode, "on");
    const wait = waitForOperatorReply({
      cfg: a.cfg, topic: "temmo-demo--to--all", id: "0123456789ab", deadline: Date.now() + 1000, mode: "stream",
      since: String(Math.floor(now / 1000)), afterMode: base.ts, read: () => null,
    });
    // Machine b never read the topic, so its message carries the prompt and not the held mode.
    await (await noteTerminalPrompt(b.env, { now })).sent;
    assert.equal((await wait).status, status, held ? "held" : "detected");
  }
});
