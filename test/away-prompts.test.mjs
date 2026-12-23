// A terminal prompt left open when the operator walks off: pushed once as the mode turns away, and answered from the phone where Claude allows it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseWireEnvelope } from "../lib/agui.ts";
import { closeTerminalCards, decideApproval, decideQuestion, dialogOverHook } from "../lib/approvals.ts";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { noteTerminalPrompt } from "../lib/presence.ts";
import { publishAfk } from "../lib/mode.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const MIN = 60_000;
const BASH = { tool_name: "Bash", tool_input: { command: "make deploy" } };
const QUESTIONS = [{ question: "Which framework?", header: "Framework", multiSelect: false, options: [{ label: "React" }, { label: "Vue" }] }];
const ASK = { tool_name: "AskUserQuestion", tool_use_id: "tool-1", tool_input: { questions: QUESTIONS } };
const BASE = "http://127.0.0.1:8795";

async function until(check, what) {
  for (const end = Date.now() + 8000; Date.now() < end; await delay(20)) { const value = await check(); if (value) return value; }
  throw new Error("never happened: " + what);
}

async function stays(count, pushed, what) {
  for (const end = Date.now() + 1500; Date.now() < end; await delay(50)) assert.equal(pushed.length, count, what);
}

// The operator typed 9 minutes ago with a 10 minute idle period; leave() shortens it, which is what the passing minute does.
async function present(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "claude", TEMMO_PEERS: "claude,codex", TEMMO_POLL_INTERVAL_MS: "0" });
  const cfg = { ...loadConfig(env), session: "aabbccddeeff0011" };
  await (await noteTerminalPrompt(env, { now: Date.now() - 9 * MIN })).sent;
  const pushed = [];
  const push = { notify: async (key, notice) => { if (!pushed.some((p) => p.key === key)) pushed.push({ key, ...notice }); return { sent: 1 }; }, publicKey: () => "", subscribe() {}, unsubscribe: () => 0, subscriptions: () => [] };
  const operator = loadConfig({ ...env, TEMMO_PEER: "operator" });
  const ui = createUi({ cfg: operator, env, push });
  t.after(() => ui.close());
  const approve = (body) => ui.handle(new Request(BASE + "/api/approve", { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify(body) }), "approve");
  const sent = (kind) => fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter((m) => m?.kind === kind);
  const card = () => until(() => sent("approval-view").at(-1), "the card");
  return { fake, cfg, pushed, approve, card, sent, leave: () => publishAfk([operator], { away: { mode: "on", idle: 5 } }) };
}

test("an open terminal prompt pushes once when the operator turns away, with no browser open", async (t) => {
  const { cfg, pushed, approve, card, leave } = await present(t);
  await decideApproval(cfg, { host: "codex", key: "permissionrequest", input: BASH });
  const { id, expiresAt } = await card();
  assert.ok(expiresAt > Date.now() + 4 * 60 * MIN, "the card outlives the longest idle period");
  await stays(0, pushed, "no push while present");
  await leave();
  await until(() => pushed.length, "the push");
  assert.deepEqual([pushed[0].key, pushed[0].title], ["demo:" + id, "Waits in the terminal · claude#aabbccddeeff0011"]);
  await stays(1, pushed, "one push per card");
  assert.equal((await approve({ id, decision: "allow" })).status, 409, "Codex's hook is gone, so nothing would read an answer");
});

test("a prompt answered before the operator left sends no push", async (t) => {
  const { cfg, pushed, card, leave } = await present(t);
  await decideApproval(cfg, { host: "codex", key: "permissionrequest", input: BASH });
  await card();
  await closeTerminalCards(cfg, { host: "codex", key: "stop" });
  await leave();
  await stays(0, pushed, "the card is closed");
});

test("Claude's open dialog takes the phone's answer once the operator is away, and not before", async (t) => {
  const { fake, cfg, pushed, approve, card, sent, leave } = await present(t);
  const waiting = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, dialogOpen: true });
  const { id } = await card();
  await until(async () => (await approve({ id, decision: "allow" })).status === 409, "the refusal while present");
  await leave();
  await until(() => pushed.length, "the push");
  assert.equal(pushed[0].title, "Approve Bash · claude#aabbccddeeff0011");
  fake.inject(broadcastTopic("demo"), `reply ${id} deny`);
  await until(async () => (await approve({ id, decision: "allow" })).status === 201, "the phone answer");
  const message = fake.state.publishes.findLast((p) => p.message.startsWith("reply " + id)).message;
  fake.injectVerified(broadcastTopic("demo"), message);
  assert.deepEqual(await waiting, { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }, "the unverified deny decided nothing");
  assert.deepEqual(sent("approval-end").map((e) => [e.id, e.reason]), [[id, "allowed"]]);
});

test("a question's answer reaches the open dialog through its PermissionRequest hook", async (t) => {
  const { fake, cfg, card, leave, sent } = await present(t);
  assert.deepEqual(await decideQuestion(cfg, { host: "claude", input: ASK, dialogOpen: true }), {}, "PreToolUse returns, so the dialog opens");
  const waiting = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: ASK, dialogOpen: true });
  const { id } = await card();
  assert.equal(sent("approval-view").length, 1);
  await leave();
  fake.injectVerified(broadcastTopic("demo"), `reply ${id} {"Which framework?":"Vue"}`);
  assert.deepEqual((await waiting).hookSpecificOutput.decision.updatedInput.answers, { "Which framework?": "Vue" });
});

test("the waiting hook ends without a decision once the terminal answers, or Claude stops it", async (t) => {
  const { cfg, card, sent } = await present(t);
  const answered = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, dialogOpen: true });
  await card();
  await until(async () => (await closeTerminalCards(cfg, { host: "claude", key: "posttooluse", input: BASH })).length, "the close");
  assert.deepEqual(await answered, {});
  const ctrl = new AbortController();
  const stopped = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, dialogOpen: true, signal: ctrl.signal });
  await until(() => sent("approval-view").length === 2, "the second card");
  ctrl.abort();
  assert.deepEqual(await stopped, {});
  assert.deepEqual(sent("approval-end").map((e) => e.reason), ["terminal", "cancelled"]);
});

test("only a Claude Code measured to draw its dialog over the hook keeps the hook waiting", () => {
  const on = (version, harness = "claude") => dialogOverHook(harness, version ? { AI_AGENT: `claude-code_${version}_harness` } : {});
  assert.deepEqual([on("2-1-353"), on("2-2-0"), on("3-0-0")], [true, true, true]);
  assert.deepEqual([on("2-1-352"), on("1-9-999"), on(""), on("2-1-353", "grok"), on("2-1-353", "codex")], [false, false, false, false, false]);
});
