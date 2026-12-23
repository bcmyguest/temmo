// How a card for a prompt open in a terminal ends when no hook event closes it: the session died, the operator skipped it,
// or the terminal rejected the call. Claude's behaviour here was measured on 2.1.353 (docs/approvals.md).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseWireEnvelope } from "../lib/agui.ts";
import { decideApproval } from "../lib/approvals.ts";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { publishMode } from "../lib/mode.ts";
import { isRunning, processStart, signalGroup } from "../lib/process.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
const BASE = "http://127.0.0.1:8795";
const MIN = 60_000;
const TOPIC = broadcastTopic("demo");
const BASH = { tool_name: "Bash", tool_input: { command: "make deploy", description: "Deploy" } };
const ALLOW = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
const CLAUDE = { AI_AGENT: "claude-code_2-1-353_harness" };
// A harness as the hook sees one: a process of that name whose hook is a child of `sh -c`, as Claude starts it.
const HARNESS = `
const { spawn } = require("node:child_process");
const child = spawn("/bin/sh", ["-c", process.env.HOOK_COMMAND + "; exit $?"], { stdio: ["pipe", "ignore", "ignore"] });
child.stdin.end(process.env.HOOK_INPUT);
setInterval(() => {}, 1000);
`;

async function until(check, what) {
  for (const end = Date.now() + 10_000; Date.now() < end; await delay(20)) { const value = await check(); if (value) return value; }
  throw new Error("never happened: " + what);
}

async function setup(t, { ui: withUi = true } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  // The UI server drops a card from its file after it posts the end, which can land after the test.
  const env = peerEnv(fake, { peer: "claude", TEMMO_PEERS: "claude,codex", TEMMO_POLL_INTERVAL_MS: "0", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = { ...loadConfig(env), session: "aabbccddeeff0011" };
  const operator = loadConfig({ ...env, TEMMO_PEER: "operator" });
  const pushed = [];
  const push = { notify: async (key, notice) => { pushed.push({ key, ...notice }); return { sent: 1 }; }, publicKey: () => "", subscribe() {}, unsubscribe: () => 0, subscriptions: () => [] };
  const ui = withUi && createUi({ cfg: operator, env, push });
  if (ui) t.after(() => ui.close());
  const post = (action, body) => ui.handle(new Request(BASE + "/api/" + action, { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify(body) }), action);
  const sent = (kind) => fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter((m) => m?.kind === kind);
  const card = (n = 1) => until(() => sent("approval-view")[n - 1], "card " + n);
  const ends = () => sent("approval-end").map((e) => [e.id, e.reason]);
  return { fake, env, cfg, pushed, post, sent, card, ends, away: () => publishMode([operator], "on") };
}

const childrenOf = (pid) => readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(" ").filter(Boolean).map(Number);

// Starts `name` with one PermissionRequest hook; returns the harness and the hook's own process.
async function startHarness(t, env, name, extra = {}) {
  const bin = join(tempDir(t, "temmo-harness-"), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, name), HARNESS);
  const child = spawn(process.execPath, [join(bin, name)], {
    stdio: "ignore", detached: true,
    env: { ...env, ...extra, HOOK_COMMAND: `'${process.execPath}' '${HOOK}' --host ${name}`, HOOK_INPUT: JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "life", cwd: "/tmp", ...BASH }) },
  });
  t.after(() => signalGroup(Number(child.pid), "SIGKILL"));
  const hook = await until(() => {
    try { const [sh] = childrenOf(child.pid); const [pid] = childrenOf(sh); return pid && { pid, start: processStart(pid) }; } catch { return null; }
  }, "the hook under its shell");
  return { child, hook };
}

test("SIGKILL of Claude ends the hook under its sh -c parent, closes the card, and an answer sent afterwards allows nothing", async (t) => {
  const { fake, env, post, card, ends, away } = await setup(t);
  const { child, hook } = await startHarness(t, env, "claude", CLAUDE);
  const { id, waits } = await card();
  assert.equal(waits, true);
  await away();
  process.kill(child.pid, "SIGKILL");
  fake.injectVerified(TOPIC, `reply ${id} allow`);
  await until(() => !isRunning(hook), "the hook to end");
  await until(() => ends().length, "the end");
  assert.ok(ends().every(([closed, reason]) => closed === id && reason === "cancelled"), JSON.stringify(ends()));
  assert.equal((await post("approve", { id, decision: "allow" })).status, 409);
});

test("the hook ends on its own after SIGKILL, with no UI server to close the card", async (t) => {
  const { env, card, ends } = await setup(t, { ui: false });
  const { child, hook } = await startHarness(t, env, "claude", CLAUDE);
  const { id } = await card();
  process.kill(child.pid, "SIGKILL");
  await until(() => !isRunning(hook), "the hook to end");
  assert.deepEqual(ends(), [[id, "cancelled"]]);
});

test("the UI server closes a card whose session process died, and pushes nothing for it", async (t) => {
  const { cfg, env, pushed, post, card, ends, away } = await setup(t);
  const { child, hook } = await startHarness(t, env, "codex");
  const { id } = await card();
  await until(() => !isRunning(hook), "Codex's hook returns at once");
  await decideApproval(cfg, { host: "codex", key: "permissionrequest", input: BASH, proc: { pid: process.pid, start: processStart(process.pid) } });
  const alive = await card(2);
  process.kill(child.pid, "SIGKILL");
  await away();
  await until(() => ends().length, "the end");
  await until(() => pushed.length, "the push for the live card");
  assert.deepEqual(ends(), [[id, "cancelled"]]);
  assert.deepEqual(pushed.map((p) => p.key), ["demo:" + alive.id]);
  assert.equal((await post("approve", { id, decision: "allow" })).status, 409);
});

test("Skip clears a view-only card in mode off, and reports neither allowed nor denied", async (t) => {
  const { fake, cfg, post, card, ends } = await setup(t);
  await decideApproval(cfg, { host: "codex", key: "permissionrequest", input: BASH });
  const { id } = await card();
  await until(async () => (await post("skip", { id })).status === 201 && ends().length, "the skip");
  assert.deepEqual(ends(), [[id, "skipped"]]);
  assert.equal(fake.state.publishes.some((p) => p.message.startsWith("reply ")), false);
  assert.equal((await post("approve", { id, decision: "allow" })).status, 409);
  assert.equal((await post("skip", { id })).status, 409);
});

test("Skip on a card whose hook waits returns no decision, which leaves the terminal dialog open", async (t) => {
  const { cfg, post, card, ends } = await setup(t);
  const waiting = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, dialogOpen: true });
  const { id } = await card();
  await until(async () => (await post("skip", { id })).status === 201 && ends().length, "the skip");
  assert.deepEqual(await waiting, {});
  assert.deepEqual(ends(), [[id, "skipped"]]);
});

test("only a card with a waiting hook lives 11 hours; a view-only one lives one idle period and the approval wait", async (t) => {
  const { cfg, card } = await setup(t, { ui: false });
  const ctrl = new AbortController();
  const waiting = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, dialogOpen: true, signal: ctrl.signal });
  assert.ok((await card()).expiresAt - Date.now() > 10 * 60 * MIN);
  ctrl.abort();
  await waiting;
  await decideApproval(cfg, { host: "codex", key: "permissionrequest", input: BASH });
  const left = (await card(2)).expiresAt - Date.now();
  assert.ok(left > 18 * MIN && left <= 19 * MIN, `${left} ms: 10 idle minutes and 540 s`);
});

test("a call rejected with feedback closes its card from the transcript, refuses a late allow, and leaves an identical later call open", async (t) => {
  const { fake, cfg, card, ends } = await setup(t, { ui: false });
  const transcript_path = join(tempDir(t, "temmo-transcript-"), "session.jsonl");
  const line = (type, block, at = Date.now()) => appendFileSync(transcript_path, JSON.stringify({ type, timestamp: new Date(at).toISOString(), message: { role: type, content: [block] } }) + "\n");
  // Claude writes a tool's input with its keys in another order than the hook gets them.
  const use = (id) => line("assistant", { type: "tool_use", id, name: "Bash", input: { description: "Deploy", command: "make deploy" } });
  const ask = () => decideApproval(cfg, { host: "claude", key: "permissionrequest", input: { ...BASH, transcript_path }, dialogOpen: true });
  use("one");
  const first = ask();
  const { id: one } = await card();
  line("user", { type: "tool_result", tool_use_id: "one", content: "The user doesn't want to proceed with this tool use.", is_error: true }, Date.now() + 1);
  fake.injectVerified(TOPIC, `reply ${one} allow`);
  assert.deepEqual(await first, {}, "the call was already rejected");
  use("two");
  const second = ask();
  const { id: two } = await card(2);
  fake.injectVerified(TOPIC, `reply ${two} allow`);
  assert.deepEqual(await second, ALLOW);
  assert.deepEqual(ends(), [[one, "terminal"], [two, "allowed"]]);
});
