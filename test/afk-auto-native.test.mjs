// AFK auto mode covers every way an agent questions the operator: native AskUserQuestion, permission prompts,
// request_approval, wait_for_answer, the Stop hook, runner-owned cards, and the mode note of an owned session.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { claimInbox } from "../lib/messaging.ts";
import { AUTO_APPROVAL_DENIED, decideApproval, decideQuestion } from "../lib/approvals.ts";
import { requestSignedApproval } from "../lib/approval-request.ts";
import { AUTO_ANSWER, askQuestion, openQuestions, waitForAnswer } from "../lib/questions.ts";
import { decideStop } from "../lib/stop.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
const ALL = "temmo-demo--to--all";
const SESSION = "aabbccddeeff0042";
const QUESTIONS = [{ question: "Which framework?", header: "Framework", multiSelect: false, options: [{ label: "React" }, { label: "Vue" }] }];
const ASK = { tool_name: "AskUserQuestion", tool_input: { questions: QUESTIONS }, tool_use_id: "toolu_auto" };
const BASH = { tool_name: "Bash", tool_input: { command: "rm -rf build" }, tool_use_id: "toolu_bash" };

const mode = (m, ts, extra = {}) => JSON.stringify({ v: 1, kind: "mode", from: "operator", mode: m, ts, ...extra });
const auto = (scope) => () => ({ mode: "auto", ts: 1, scope });
const envelopes = (fake, topic = ALL) => fake.state.publishes.filter((p) => p.topic === topic).map((p) => parseWireEnvelope(p.message)).filter(Boolean);
const cards = (fake) => envelopes(fake).filter((e) => e.kind === "approval");
const records = (fake) => envelopes(fake).filter((e) => e.kind === "msg" && e.priority === "fyi" && e.progress === true);

async function setup(t, extra = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "claude", TEMMO_SESSION: SESSION, TEMMO_APPROVAL_S: "1", ...extra });
  return { fake, env, cfg: { ...loadConfig(env), session: SESSION } };
}

async function published(fake, check, what) {
  for (let i = 0; i < 300; i++) {
    const found = check();
    if (found) return found;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("native AskUserQuestion (PreToolUse): auto denies it with the auto answer, records it and pushes nothing", async (t) => {
  for (const scope of ["all", "risky", "choices"]) {
    const { fake, cfg } = await setup(t);
    const out = await decideQuestion(cfg, { input: ASK, mode: auto(scope) });
    assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: AUTO_ANSWER } }, scope);
    assert.deepEqual(cards(fake), [], `${scope}: no phone card`);
    assert.equal(records(fake).length, 1);
    assert.equal(records(fake)[0].body, "Question: Which framework?\nOptions: React | Vue\nauto: agent's choice");
  }
});

test("native AskUserQuestion (PreToolUse): mode on still puts the card on the phone", async (t) => {
  const { fake, cfg } = await setup(t);
  const out = await decideQuestion(cfg, { input: ASK, mode: () => ({ mode: "on", ts: 1 }) });
  assert.deepEqual(out, {});
  assert.equal(cards(fake).length, 1);
  assert.deepEqual(records(fake), []);
});

test("the hook script denies a PreToolUse AskUserQuestion in auto mode", async (t) => {
  const { fake, env } = await setup(t);
  fake.inject(ALL, mode("auto", Date.now(), { scope: "all" }));
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, "--host", "claude"], { env, stdio: ["pipe", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (d) => { text += d; });
    child.on("close", () => resolve(JSON.parse(text)));
    child.stdin.end(JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s-auto-ask", cwd: "/tmp", ...ASK }));
  });
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(out.hookSpecificOutput.permissionDecisionReason, AUTO_ANSWER);
  assert.deepEqual(cards(fake), []);
});

test("PermissionRequest AskUserQuestion: auto denies with the auto answer; mode on asks the phone", async (t) => {
  const a = await setup(t);
  const out = await decideApproval(a.cfg, { host: "claude", key: "permissionrequest", input: { ...ASK, tool_use_id: "toolu_sub" }, mode: auto("risky") });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: AUTO_ANSWER } } });
  assert.deepEqual(cards(a.fake), []);
  const on = await setup(t);
  assert.deepEqual(await decideApproval(on.cfg, { host: "claude", key: "permissionrequest", input: { ...ASK, tool_use_id: "toolu_sub2" }, mode: () => ({ mode: "on", ts: 1 }) }), {});
  assert.equal(cards(on.fake).length, 1);
});

test("PermissionRequest tool approval: auto all refuses it with no card; auto risky and mode on still ask the phone", async (t) => {
  for (const host of ["claude", "codex"]) {
    const all = await setup(t);
    const out = await decideApproval(all.cfg, { host, key: "permissionrequest", input: BASH, mode: auto("all") });
    assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: AUTO_APPROVAL_DENIED } } });
    assert.deepEqual(cards(all.fake), []);
    assert.equal(records(all.fake)[0].body, "Approval: Bash: rm -rf build\nauto: refused");
  }
  await Promise.all([auto("risky"), auto("choices"), () => ({ mode: "on", ts: 1 })].map(async (m) => {
    const { fake, cfg } = await setup(t);
    assert.deepEqual(await decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, mode: m }), {});
    assert.equal(cards(fake).length, 1);
    assert.deepEqual(records(fake), []);
  }));
});

test("request_approval: auto all returns auto with no card; auto risky still asks the phone", async (t) => {
  const all = await setup(t);
  const r = await requestSignedApproval(all.cfg, { tool: "Bash", input: { command: "rm -rf build" }, reason: "clean", seconds: 1, mode: async () => auto("all")() });
  assert.deepEqual([r.status, r.note], ["auto", AUTO_APPROVAL_DENIED]);
  assert.deepEqual(cards(all.fake), []);
  const risky = await setup(t);
  const asked = await requestSignedApproval(risky.cfg, { tool: "Bash", input: { command: "rm -rf build" }, reason: "clean", seconds: 1, mode: async () => auto("risky")() });
  assert.equal(asked.status, "timeout");
  assert.equal(cards(risky.fake).length, 1);
});

test("wait_for_answer: a question asked before auto mode returns auto; a risky one keeps waiting; mode on is unchanged", async (t) => {
  const { fake, cfg } = await setup(t);
  fake.inject(ALL, mode("on", Date.now() - 1000));
  await claimInbox(cfg);
  const plain = await askQuestion(cfg, "Rename the helper?", { agent: true, seconds: 0 });
  const paid = await askQuestion(cfg, "Spend $40?", { agent: true, kind: "paid", seconds: 0 });
  assert.equal((await waitForAnswer(cfg, plain.id, { seconds: 1, intervalMs: 20 })).status, "pending", "mode on waits");
  fake.inject(ALL, mode("auto", Date.now(), { scope: "risky" }));
  assert.deepEqual(await waitForAnswer(cfg, plain.id, { seconds: 1, intervalMs: 20 }), { id: plain.id, status: "auto", answer: AUTO_ANSWER });
  assert.equal((await waitForAnswer(cfg, paid.id, { seconds: 1, intervalMs: 20 })).status, "pending");
  assert.deepEqual(openQuestions(cfg).map((q) => q.id), [paid.id]);
});

test("Stop hook: auto mode releases a question asked before it with the auto answer; a risky one still holds", async (t) => {
  const { fake, cfg } = await setup(t);
  fake.inject(ALL, mode("on", Date.now() - 1000));
  await claimInbox(cfg);
  const plain = await askQuestion(cfg, "Rename the helper?", { agent: true, important: true, seconds: 1, intervalMs: 20 });
  const paid = await askQuestion(cfg, "Spend $40?", { agent: true, important: true, kind: "paid", seconds: 1, intervalMs: 20 });
  fake.inject(ALL, mode("auto", Date.now(), { scope: "risky" }));
  await claimInbox(cfg);
  const r = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, wait: async () => {} });
  assert.deepEqual([r.action, r.why], ["continue", "answer"]);
  assert.match(r.text, new RegExp(`AFK mode is AUTO: your question id=${plain.id} gets no operator answer`));
  assert.ok(r.text.includes(AUTO_ANSWER));
  assert.deepEqual(openQuestions(cfg).map((q) => q.id), [paid.id]);
  let clock = Date.now();
  const held = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, now: () => clock, sliceMaxS: 1, wait: async (ms) => { clock += ms; } });
  assert.deepEqual([held.action, held.why], ["continue", "important"]);
});

test("Stop hook in mode on is unchanged: an important question holds", async (t) => {
  const { fake, cfg } = await setup(t);
  fake.inject(ALL, mode("on", Date.now()));
  await claimInbox(cfg);
  await askQuestion(cfg, "Rename the helper?", { agent: true, important: true, seconds: 1, intervalMs: 20 });
  let clock = Date.now();
  const held = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, now: () => clock, sliceMaxS: 1, wait: async (ms) => { clock += ms; } });
  assert.deepEqual([held.action, held.why], ["continue", "important"]);
  assert.equal(openQuestions(cfg).length, 1);
});

test("a runner-owned session hears of auto mode on its next turn, once, and hears when it ends", async (t) => {
  const nativeId = "s-afk-auto-turn";
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const cfg = loadConfig(env, { cwd: "/srv/demo" });
  const label = sessionLabel(nativeId);
  writeOwned(cfg, { v: 1, label, address: `claude#${label}`, workflowId: "session-y", harness: "claude", nativeId, project: "demo", cwd: "/srv/demo", place: "folder", permissionMode: "auto", status: "idle", run: null, approvals: [], createdAt: Date.now() });
  const hook = (event, args = []) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args, "--host", "claude"], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => resolve(JSON.parse(out.trim().split("\n").pop() || "{}")?.hookSpecificOutput?.additionalContext ?? ""));
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: nativeId, cwd: "/srv/demo", source: "startup", prompt: "go on" }));
  });
  fake.inject(ALL, mode("on", Date.now() - 2000));
  assert.doesNotMatch(await hook("SessionStart"), /AFK mode/);
  assert.equal(await hook("UserPromptSubmit"), "", "mode on: no note, as before");
  fake.inject(ALL, mode("auto", Date.now() - 1000, { scope: "all" }));
  assert.match(await hook("UserPromptSubmit"), /AFK mode is AUTO \(scope all\)/);
  assert.equal(await hook("UserPromptSubmit"), "", "once per change");
  fake.inject(ALL, mode("off", Date.now()));
  assert.match(await hook("UserPromptSubmit"), /AFK mode is OFF, no longer AUTO/);
  assert.equal(await hook("UserPromptSubmit"), "");
});

function runnerSetup(fake) {
  const home = tempDir({ after }, "temmo-runner-auto-");
  startInFolder(home);
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000",
  };
  return { env, cfg: loadConfig(env, { cwd: root }), db: path.join(home, "state", "runner.db") };
}

async function runnerCase(t, modeEnvelope, prompt) {
  const fake = await startFakeNtfy();
  const ctx = runnerSetup(fake);
  if (modeEnvelope) fake.inject(ALL, modeEnvelope);
  const adapter = createFakeAdapter({ harness: "claude" });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0 });
  await runner.boot();
  t.after(async () => { await runner.stop(); await fake.close(); });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt });
  return { fake, adapter, runner, session };
}

test("runner-owned question: auto denies it with the auto answer and publishes no card", async (t) => {
  const { fake, adapter, runner, session } = await runnerCase(t, mode("auto", Date.now(), { scope: "risky" }), "ask: Use pnpm?");
  const respond = await published(fake, () => adapter.calls.find((c) => c.op === "respond"), "respond");
  assert.deepEqual(respond.decision, { behavior: "deny", message: AUTO_ANSWER });
  await runner.settle();
  assert.deepEqual(cards(fake), []);
  assert.deepEqual(envelopes(fake).filter((e) => e.kind === "approval-end"), []);
  assert.deepEqual(runner.get(session).approvals, []);
  assert.equal(records(fake)[0].body, "Question: Use pnpm?\nOptions: Yes | No\nauto: agent's choice");
});

test("runner-owned tool approval: auto all refuses it with no card", async (t) => {
  const { fake, adapter } = await runnerCase(t, mode("auto", Date.now(), { scope: "all" }), "approve: rm -rf build");
  const respond = await published(fake, () => adapter.calls.find((c) => c.op === "respond"), "respond");
  assert.deepEqual(respond.decision, { behavior: "deny", message: AUTO_APPROVAL_DENIED });
  assert.deepEqual(cards(fake), []);
});

test("runner-owned tool approval: auto risky and mode on still publish the card", async (t) => {
  for (const m of [mode("auto", Date.now(), { scope: "risky" }), mode("on", Date.now())]) {
    const { fake, adapter } = await runnerCase(t, m, "approve: rm -rf build");
    await published(fake, () => cards(fake)[0], "approval card");
    assert.equal(adapter.calls.find((c) => c.op === "respond"), undefined);
  }
});

test("runner-owned question in mode on still publishes the card", async (t) => {
  const { fake } = await runnerCase(t, mode("on", Date.now()), "ask: Use pnpm?");
  const card = await published(fake, () => cards(fake)[0], "question card");
  assert.equal(card.questions[0].question, "Use pnpm?");
});
