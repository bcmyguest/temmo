// AFK auto mode: the mode and its scope travel and persist, ask_question answers itself within the scope, and the UI and CLI set it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEvent, parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { claimInbox, sendMessage } from "../lib/messaging.ts";
import { autoAnswers, currentMode, latestMode, modeNote, operatorConfigs, parseMode, publishMode, storedMode, takeModeNote } from "../lib/mode.ts";
import { AUTO_ANSWER, RUN_ANSWER, askQuestion, openQuestions, waitForAnswer, waitRequestedAt } from "../lib/questions.ts";
import { decideStop } from "../lib/stop.ts";
import { OPS } from "../lib/surfaces/ops.ts";
import { runCli } from "../lib/cli.ts";
import { composerActions } from "../web/lib/composer-actions.js";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";

const ALL = "temmo-demo--to--all";
const SESSION = "aabbccddeeff0123";
const ORIGIN = "http://127.0.0.1:8795";
const mode = (m, ts, extra = {}) => JSON.stringify({ v: 1, kind: "mode", from: "operator", mode: m, ts, ...extra });
const envelopes = (fake) => fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter(Boolean);
const op = (name) => OPS.find((o) => o.name === name);

async function session(t, scope) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "alice", TEMMO_SESSION: SESSION }));
  if (scope !== undefined) {
    fake.inject(ALL, mode("auto", Date.now(), scope ? { scope } : {}));
    await claimInbox(cfg);
  }
  return { fake, cfg };
}

test("an auto mode envelope carries its scope; a missing or unknown scope reads as risky", () => {
  assert.deepEqual(parseMode(mode("auto", 5, { scope: "all" })), { mode: "auto", ts: 5, scope: "all" });
  assert.deepEqual(parseMode(mode("auto", 5, { scope: "choices" })), { mode: "auto", ts: 5, scope: "choices" });
  assert.deepEqual(parseMode(mode("auto", 5)), { mode: "auto", ts: 5, scope: "risky" });
  assert.deepEqual(parseMode(mode("auto", 5, { scope: "everything" })), { mode: "auto", ts: 5, scope: "risky" });
  assert.deepEqual(parseMode(mode("on", 5, { scope: "all" })), { mode: "on", ts: 5 }, "only auto has a scope");
  assert.deepEqual(latestMode([mode("on", 1), mode("auto", 2, { scope: "all" })].map((message) => ({ message }))), { mode: "auto", ts: 2, scope: "all" });
});

test("a session records auto mode with its scope, and the project record keeps the scope", async (t) => {
  const { fake, cfg } = await session(t);
  fake.inject(ALL, mode("auto", 1000, { scope: "choices" }));
  assert.deepEqual(await currentMode(cfg), { mode: "auto", ts: 1000, scope: "choices" });
  assert.deepEqual(storedMode(cfg), { mode: "auto", ts: 1000, scope: "choices" });
  assert.deepEqual(JSON.parse(readFileSync(join(cfg.stateDir, cfg.project, "operator-mode.json"), "utf8")), { mode: "auto", ts: 1000, scope: "choices" });
  // A later scope change is a new envelope, so the session takes it.
  fake.inject(ALL, mode("auto", 2000, { scope: "all" }));
  await claimInbox(cfg);
  assert.deepEqual(storedMode(cfg), { mode: "auto", ts: 2000, scope: "all" });
});

test("autoAnswers: risky answers all but kinds, all answers every question, choices only questions with options", () => {
  const auto = (scope) => ({ mode: "auto", ts: 1, scope });
  assert.equal(autoAnswers(auto("risky"), {}), true);
  assert.equal(autoAnswers(auto("risky"), { options: true, kind: "paid" }), false);
  assert.equal(autoAnswers(auto("all"), { kind: "destructive" }), true);
  assert.equal(autoAnswers(auto("choices"), { options: true }), true);
  assert.equal(autoAnswers(auto("choices"), {}), false);
  for (const m of ["on", "off", "quiet"]) assert.equal(autoAnswers({ mode: m, ts: 1 }, {}), false);
});

test("the auto mode note names the scope, the risk kinds and the auto answer", async (t) => {
  const note = modeNote("auto", { session: SESSION, scope: "choices" });
  assert.match(note, /AFK mode is AUTO \(scope choices\)/);
  assert.match(note, /Do not ask about routine steps/);
  assert.match(note, /set kind honestly \(paid, destructive, merge, scope\)/);
  assert.match(note, /a free-text question goes to the operator's phone/);
  assert.match(note, /wait_for_operator returns at once/);
  const { cfg } = await session(t, "all");
  assert.match(await takeModeNote(cfg), /AUTO \(scope all\).*nothing reaches the operator's phone/);
});

test("auto risky: a routine question returns auto at once, with no phone question, open question or wait, and a channel record", async (t) => {
  const { fake, cfg } = await session(t, "risky");
  const before = fake.state.publishes.length;
  const r = await askQuestion(cfg, "Use pnpm or npm?", { agent: true, choices: [{ label: "pnpm" }, { label: "npm" }], seconds: 1 });
  assert.equal(r.status, "auto");
  assert.equal(r.answer, AUTO_ANSWER);
  assert.match(r.id, /^[a-f0-9]{12}$/);
  assert.deepEqual(openQuestions(cfg), []);
  assert.equal(waitRequestedAt(cfg), 0);
  const sent = fake.state.publishes.slice(before);
  assert.equal(sent.length, 1, "only the record goes out");
  const record = parseWireEnvelope(sent[0].message);
  assert.deepEqual([record.kind, record.from, record.toSession, record.to, record.priority, record.progress], ["msg", "alice", undefined, "all", "fyi", true]);
  assert.equal(record.session, SESSION);
  assert.equal(record.body, "Question: Use pnpm or npm?\nOptions: pnpm | npm\nauto: agent's choice");
});

test("auto risky: a question with a risk kind goes to the phone and makes the Stop hook wait", async (t) => {
  const { fake, cfg } = await session(t, "risky");
  const r = await askQuestion(cfg, "Spend $40 on a bigger runner?", { agent: true, kind: "paid", seconds: 1, intervalMs: 20 });
  assert.equal(r.status, "pending");
  assert.equal(openQuestions(cfg).length, 1);
  assert.ok(waitRequestedAt(cfg) > 0);
  assert.ok(fake.state.publishes.some((p) => p.message.includes("Spend $40 on a bigger runner?")));
  await assert.rejects(askQuestion(cfg, "Delete it?", { agent: true, kind: "risky" }), /kind must be one of paid, destructive, merge, scope/);
});

test("auto all answers even a risky question; auto choices answers options and publishes free text", async (t) => {
  const all = await session(t, "all");
  assert.equal((await askQuestion(all.cfg, "Force-push the branch?", { agent: true, kind: "destructive", seconds: 1 })).status, "auto");
  assert.ok(!all.fake.state.publishes.some((p) => p.message.includes("Reply in this topic")));

  const choices = await session(t, "choices");
  assert.equal((await askQuestion(choices.cfg, "Which port?", { agent: true, choices: [{ label: "8080" }, { label: "9090" }], seconds: 1 })).status, "auto");
  const free = await askQuestion(choices.cfg, "What should the banner say?", { agent: true, seconds: 1, intervalMs: 20 });
  assert.equal(free.status, "pending");
  assert.ok(choices.fake.state.publishes.some((p) => p.message.includes("What should the banner say?") && p.message.includes("Reply in this topic")));
});

test("auto mode answers only an agent's own question: a temmo-made question still goes to the phone", async (t) => {
  const { fake, cfg } = await session(t, "all");
  const r = await askQuestion(cfg, "Set permission auto on team x?", { choices: [{ label: "Apply" }, { label: "Cancel" }], seconds: 1, intervalMs: 20 });
  assert.equal(r.status, "pending");
  assert.ok(envelopes(fake).some((e) => e.kind === "approval" && e.summary === "Set permission auto on team x?"));
});

test("the ask_question tool passes kind and answers itself in auto mode", async (t) => {
  const { cfg } = await session(t, "risky");
  assert.deepEqual(op("ask_question").inputSchema.properties.kind.enum, ["paid", "destructive", "merge", "scope"]);
  const r = await op("ask_question").handler({ question: "Rename the helper?", session: SESSION }, { cfg, host: "claude", env: {} });
  assert.equal(r.status, "auto");
  const risky = await op("ask_question").handler({ question: "Merge to main?", kind: "merge", wait_seconds: 1, session: SESSION }, { cfg, host: "claude", env: {} });
  assert.equal(risky.status, "pending");
});

test("wait_for_operator in auto mode returns at once and records no wait; in on it still waits", async (t) => {
  for (const scope of ["risky", "all", "choices"]) {
    const { cfg } = await session(t, scope);
    const r = await op("wait_for_operator").handler({ session: SESSION }, { cfg, host: "claude", env: {} });
    assert.equal(r.waiting, false);
    assert.equal(r.status, "auto");
    assert.match(r.note, /proceed on your own judgment/);
    assert.equal(waitRequestedAt(cfg), 0);
  }
  const { fake, cfg } = await session(t);
  fake.inject(ALL, mode("on", Date.now()));
  await claimInbox(cfg);
  assert.equal((await op("wait_for_operator").handler({ session: SESSION }, { cfg, host: "claude", env: {} })).waiting, true);
});

test("auto mode: the Stop hook waits after a question that reached the phone", async (t) => {
  const { fake, cfg } = await session(t, "risky");
  const operator = loadConfig(peerEnv(fake, { peer: "operator" }));
  await askQuestion(cfg, "Drop the old table?", { agent: true, kind: "destructive", seconds: 1, intervalMs: 20 });
  let clock = Date.now();
  const wait = async (ms) => {
    clock += Math.min(ms, 60_000);
    if (clock > Date.now() + 60_000) await sendMessage(operator, "all", `@alice#${SESSION} Keep it`);
  };
  const r = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, now: () => clock, wait });
  assert.equal(r.action, "continue");
  assert.equal(r.why, "messages");
});

test("temmo afk auto publishes the scope (risky by default), shows it, and refuses an unknown scope", async (t) => {
  const fake = await startFakeNtfy({ token: "fixture-only" });
  const root = tempDir(t, "temmo-afk-auto-");
  t.after(() => { rmSync(root, { recursive: true, force: true }); return fake.close(); });
  mkdirSync(join(root, "temmo"));
  writeFileSync(join(root, "token"), "fixture-only");
  writeFileSync(join(root, "temmo", "projects.json"), JSON.stringify([{ root: join(root, "one"), project: "one", url: fake.url, tokenFile: join(root, "token") }]));
  const env = { XDG_CONFIG_HOME: root, XDG_STATE_HOME: root, PATH: process.env.PATH };
  let out = "";
  let err = "";
  const io = { env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, now: () => 50 };
  assert.equal(await runCli(["afk", "auto"], io), 0, err);
  assert.equal(out, "afk auto risky: one\n");
  out = "";
  assert.equal(await runCli(["afk", "auto", "choices"], { ...io, now: () => 51 }), 0, err);
  assert.equal(out, "afk auto choices: one\n");
  assert.deepEqual(envelopes(fake).map((e) => [e.mode, e.scope, e.ts]), [["auto", "risky", 50], ["auto", "choices", 51]]);
  out = "";
  assert.equal(await runCli(["afk"], io), 0, err);
  assert.equal(out, "one\tauto choices\n");
  assert.equal(await runCli(["afk", "auto", "sometimes"], io), 1);
  assert.equal(await runCli(["afk", "on", "all"], io), 1);
  assert.match(err, /afk auto \[risky\|all\|choices\]/);
  await assert.rejects(publishMode(operatorConfigs(env), "on", { scope: "all" }), /scope must be one of/);
});

test("the UI sets auto mode with a scope from /afk and the afk action, and the Actions menu lists the scopes", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const modes = [];
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator" })), setMode: async (cfgs, m, by, scope) => { modes.push([m, scope]); } });
  t.after(() => ui.close());
  const post = (action, body) => ui.handle(new Request(`${ORIGIN}/api/${action}`, {
    method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), action);
  assert.deepEqual(await (await post("command", { target: "all", command: "/afk auto all" })).json(), { status: "succeeded", detail: "AFK auto all for 1 project." });
  assert.deepEqual(await (await post("command", { target: "all", command: "/afk auto" })).json(), { status: "succeeded", detail: "AFK auto for 1 project." });
  assert.equal((await (await post("command", { target: "all", command: "/afk on all" })).json()).status, "failed");
  assert.equal((await post("afk", { mode: "auto", scope: "choices" })).status, 201);
  assert.equal((await post("afk", { mode: "auto", scope: "never" })).status, 400);
  assert.equal((await post("afk", { mode: "quiet", scope: "all" })).status, 400);
  assert.deepEqual(modes, [["auto", "all"], ["auto", undefined], ["auto", "choices"]]);

  const afk = composerActions("claude").find((entry) => entry.name === "afk");
  const auto = afk.values.find((value) => value.value === "auto");
  assert.deepEqual(auto.values.map((value) => value.command), ["/afk auto risky", "/afk auto all", "/afk auto choices"]);
});

test("a runner-owned session's SessionStart carries the auto mode note; in mode on it carries none, as before", async (t) => {
  const hook = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
  const nativeId = "s-afk-auto-1";
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const cfg = loadConfig(env, { cwd: "/srv/demo" });
  const label = sessionLabel(nativeId);
  writeOwned(cfg, { v: 1, label, address: `claude#${label}`, workflowId: "session-x", harness: "claude", nativeId, project: "demo", cwd: "/srv/demo", place: "folder", permissionMode: "auto", status: "idle", run: null, approvals: [], createdAt: Date.now() });
  const start = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [hook, "--host", "claude"], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => resolve(JSON.parse(out.trim().split("\n").pop() || "{}")?.hookSpecificOutput?.additionalContext ?? ""));
    child.stdin.end(JSON.stringify({ hook_event_name: "SessionStart", session_id: nativeId, cwd: "/srv/demo", source: "startup" }));
  });
  fake.inject(ALL, mode("on", Date.now() - 1000));
  assert.doesNotMatch(await start(), /AFK mode/);
  fake.inject(ALL, mode("auto", Date.now(), { scope: "choices" }));
  assert.match(await start(), /AFK mode is AUTO \(scope choices\)/);
});

test("the UI state carries the auto scope for the sidebar AFK switch, and no scope outside auto", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "operator" }));
  const ui = createUi({ cfg });
  t.after(() => ui.close());
  const reader = ui.events(new Request("http://localhost/api/events")).body.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel());
  let buffer = "";
  const frame = async () => {
    while (!buffer.includes("\n\n")) buffer += (await reader.read()).value;
    const block = buffer.slice(0, buffer.indexOf("\n\n"));
    buffer = buffer.slice(block.length + 2);
    return block;
  };
  await frame();
  await frame();
  await publishMode([cfg], "auto", { scope: "choices" });
  assert.deepEqual(parseEvent((await frame()).slice(6))?.snapshot?.afkScope, "choices");
  await publishMode([cfg], "on");
  const on = parseEvent((await frame()).slice(6))?.snapshot;
  assert.deepEqual([on?.mode, on?.afkScope], ["on", undefined]);
});

// A factory feature run asked the operator which task to build; pattern runs decide for themselves whatever the mode.
test("a pattern run's question answers itself in mode off; one with a risk kind still reaches the phone", async (t) => {
  const { fake, cfg } = await session(t);
  const r = await askQuestion(cfg, "Which task should I build?", { agent: true, patternRun: true, choices: [{ label: "a" }, { label: "b" }], seconds: 1 });
  assert.equal(r.status, "auto");
  assert.equal(r.answer, RUN_ANSWER);
  assert.deepEqual(openQuestions(cfg), []);
  assert.equal(waitRequestedAt(cfg), 0);
  const before = fake.state.publishes.length;
  const risky = await askQuestion(cfg, "Merge #12?", { agent: true, patternRun: true, kind: "merge", seconds: 1 });
  assert.equal(risky.status, "pending");
  assert.equal(openQuestions(cfg).length, 1);
  assert.ok(fake.state.publishes.slice(before).some((p) => /Merge #12\?/.test(p.message)));
});

// Questions a pattern run asked before it answered itself stayed open on the phone; the run closes them at its next wait or Stop.
const withRole = (t) => {
  const saved = process.env.TEMMO_PATTERN_ROLE;
  process.env.TEMMO_PATTERN_ROLE = "engineer";
  t.after(() => { if (saved === undefined) delete process.env.TEMMO_PATTERN_ROLE; else process.env.TEMMO_PATTERN_ROLE = saved; });
};

test("a pattern run's open routine question closes at its next wait_for_answer; a risky one keeps waiting", async (t) => {
  const { cfg } = await session(t);
  const plain = await askQuestion(cfg, "Which task should I build?", { agent: true, seconds: 0 });
  const risky = await askQuestion(cfg, "Merge #12?", { agent: true, kind: "merge", seconds: 0 });
  assert.equal((await waitForAnswer(cfg, plain.id, { seconds: 1, intervalMs: 20 })).status, "pending", "outside a run it waits");
  assert.deepEqual(await waitForAnswer(cfg, plain.id, { seconds: 1, intervalMs: 20, patternRun: true }), { id: plain.id, status: "auto", answer: RUN_ANSWER });
  assert.equal((await waitForAnswer(cfg, risky.id, { seconds: 1, intervalMs: 20, patternRun: true })).status, "pending");
  assert.deepEqual(openQuestions(cfg).map((q) => q.id), [risky.id]);
});

test("Stop hook: a pattern run's open routine questions close with the run answer; a risky one stays open", async (t) => {
  const { cfg } = await session(t);
  const plain = await askQuestion(cfg, "Which task should I build?", { agent: true, important: true, seconds: 1 });
  const risky = await askQuestion(cfg, "Spend $40?", { agent: true, kind: "paid", seconds: 1 });
  withRole(t);
  const r = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, wait: async () => {} });
  assert.deepEqual([r.action, r.why], ["continue", "answer"]);
  assert.match(r.text, new RegExp(`question id=${plain.id} gets no operator answer`));
  assert.ok(r.text.includes(RUN_ANSWER));
  assert.deepEqual(openQuestions(cfg).map((q) => q.id), [risky.id]);
});

test("the wait_for_answer tool closes a pattern run's open routine question", async (t) => {
  const { cfg } = await session(t);
  const plain = await askQuestion(cfg, "Which task?", { agent: true, seconds: 1 });
  withRole(t);
  const r = await op("wait_for_answer").handler({ id: plain.id, wait_seconds: 1 }, { cfg, host: "claude" });
  assert.deepEqual(r, { id: plain.id, status: "auto", answer: RUN_ANSWER });
});

test("the ask_question tool marks a question from a pattern run's role", async (t) => {
  const { cfg } = await session(t);
  const saved = process.env.TEMMO_PATTERN_ROLE;
  process.env.TEMMO_PATTERN_ROLE = "engineer";
  t.after(() => { if (saved === undefined) delete process.env.TEMMO_PATTERN_ROLE; else process.env.TEMMO_PATTERN_ROLE = saved; });
  const r = await op("ask_question").handler({ question: "Which task?", options: [{ label: "a" }, { label: "b" }], wait_seconds: 1 }, { cfg, host: "claude" });
  assert.equal(r.status, "auto");
  assert.equal(r.answer, RUN_ANSWER);
});
