// The operator allowing a tool "for the session" must keep meaning the session, not the adapter process. The runner
// rebuilds a session's adapter for every turn (liveHandle), so a grant held only in the adapter's memory was gone by
// the next reply: measured 2026-12-20, temmo-reply_to_operator prompted on every turn of cursor#694e6b99d332567e.
// The grant now rides the owned record, and the adapter seeds its set from it.
//
// This file carries its own fake CLI: the shared fake advertises loadSession without implementing session/load.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EventType } from "@ag-ui/core";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { grantKey } from "../lib/acp/permission.ts";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "fake-grant-session";
// A CLI that asks permission before one shell call, and answers session/load so a resume can open.
const FAKE = `#!/usr/bin/env node
const write = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (body) => write({ method: "session/update", params: { sessionId: "${SESSION}", update: body } });
let waiting = null;
const ask = (id) => {
  write({ id: 900, method: "session/request_permission", params: {
    sessionId: "${SESSION}",
    toolCall: { toolCallId: "call-1", title: "\`ls -1\`", kind: "execute", status: "pending", rawInput: {} },
    options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" },
              { optionId: "allow-session", name: "Allow for session", kind: "allow_always" },
              { optionId: "reject-once", name: "Reject", kind: "reject_once" }],
  } });
  waiting = () => write({ id, result: { stopReason: "end_turn" } });
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let i = buffer.indexOf("\\n"); i >= 0; i = buffer.indexOf("\\n")) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && msg.method === undefined) { if (waiting) { const go = waiting; waiting = null; go(); } continue; }
    if (msg.method === "initialize") write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
    else if (msg.method === "session/new") write({ id: msg.id, result: { sessionId: "${SESSION}" } });
    else if (msg.method === "session/load" || msg.method === "session/resume") write({ id: msg.id, result: { sessionId: "${SESSION}" } });
    else if (msg.method === "session/prompt") {
      update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", title: "\`ls -1\`", rawInput: { command: "ls -1" } });
      ask(msg.id);
    } else if (msg.id !== undefined) write({ id: msg.id, error: { code: -32601, message: "unknown " + msg.method } });
  }
});
process.stdin.on("end", () => process.exit(0));
`;

function env() {
  const home = tempDir({ after }, "temmo-cursor-grant-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const bin = path.join(home, "fake-cursor-agent");
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  return { root, env: { PATH: process.env.PATH, HOME: home, TEMMO_CURSOR_BIN: bin } };
}

function ctxFor() {
  const events = [];
  const grants = [];
  return { events, grants, emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal, grant: (key) => grants.push(key) };
}

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const open = (t, ctx) => cursorAdapter({ env: t.env }).open(
  { project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: t.env }, ctx);

test("a grant key is stable for an MCP call whose kind is 'other'", () => {
  const call = { toolCallId: "a", title: "temmo-reply_to_operator: reply_to_operator", kind: "other", rawInput: {} };
  const again = { toolCallId: "b", title: "temmo-reply_to_operator: reply_to_operator", kind: "other", rawInput: { message_id: "x" } };
  assert.equal(grantKey(call), grantKey(again), "the key must not depend on the call id or its input");
  assert.equal(grantKey(call), "title:temmo-reply_to_operator: reply_to_operator");
});

test("allow for the session reports its key, so the runner can keep it on the record", async () => {
  const t = env();
  const ctx = ctxFor();
  const handle = await open(t, ctx);
  await handle.send({ text: "go" });
  const asked = await until(() => ctx.events.find((e) => e.name === "temmo.approval-requested"), "approval card");
  await handle.respond(asked.value.interruptId, { behavior: "allow", scope: "session" });
  await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  assert.deepEqual(ctx.grants, ["kind:execute"], "the runner is told which key to keep");
  await handle.close();
});

test("an allow-once grant is not kept", async () => {
  const t = env();
  const ctx = ctxFor();
  const handle = await open(t, ctx);
  await handle.send({ text: "go" });
  const asked = await until(() => ctx.events.find((e) => e.name === "temmo.approval-requested"), "approval card");
  await handle.respond(asked.value.interruptId, { behavior: "allow" });
  await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  assert.deepEqual(ctx.grants, [], "a single call's allowance is not a session grant");
  await handle.close();
});

test("a resumed adapter seeds its grants from the owned record, so it stops asking", async () => {
  const t = env();
  const ctx = ctxFor();
  const record = {
    address: "cursor#0123456789abcdef", nativeId: SESSION, project: "demo", cwd: t.root,
    place: "folder", permissionMode: "supervised", status: "idle", approvals: [], v: 1, label: "0123456789abcdef",
    workflowId: "session-test", harness: "cursor", run: null,
    grants: ["kind:execute"],
  };
  const handle = await cursorAdapter({ env: t.env }).resume(record, ctx, t.env);
  await handle.send({ text: "go" });
  await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  assert.equal(ctx.events.some((e) => e.name === "temmo.approval-requested"), false, "a kept grant is answered without a card");
  await handle.close();
});

// Cursor can offer only allow_once, with no allow_always: the shape it sends for an MCP call. Picking "allow for the
// session" there cannot grant a session, and recording it anyway made temmo answer the call itself next turn while
// Cursor still asked, so the prompt returned (measured 2026-12-20, temmo-reply_to_operator).
const ONCE_ONLY = FAKE
  .replace('{ optionId: "allow-session", name: "Allow for session", kind: "allow_always" },\n              ', "");

test("allow for the session is not recorded when the request offers no session grant", async () => {
  const home = tempDir({ after }, "temmo-cursor-nogrant-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const bin = path.join(home, "fake-once-only");
  writeFileSync(bin, ONCE_ONLY);
  chmodSync(bin, 0o755);
  const ctx = ctxFor();
  const handle = await cursorAdapter({ env: { PATH: process.env.PATH, HOME: home, TEMMO_CURSOR_BIN: bin } })
    .open({ project: "demo", cwd: root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: { PATH: process.env.PATH, HOME: home, TEMMO_CURSOR_BIN: bin } }, ctx);
  await handle.send({ text: "go" });
  const asked = await until(() => ctx.events.find((e) => e.name === "temmo.approval-requested"), "approval card");
  await handle.respond(asked.value.interruptId, { behavior: "allow", scope: "session" });
  await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  assert.deepEqual(ctx.grants, [], "a session grant the CLI never made must not be kept");
  await handle.close();
});
