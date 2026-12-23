#!/usr/bin/env node
// A minimal ACP agent whose shape FAKE_ACP_VARIANT (JSON) sets, for what fake-acp-agent.mjs cannot be: an agent without
// models, load or resume, one that needs a login, one that calls client methods temmo refuses, and one that dies mid-turn.
// Keys: caps (agentCapabilities, replacing the default {}), models, modes, authMethods, newError, noise, clientCall,
// dieOnPrompt (exit code), ignoreCancel, deaf (ignores SIGTERM and a closed stdin). FAKE_ACP_LOG gets one JSON line per argv and RPC.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (!args.length) process.exit(0); // loaded by the test glob; no argv means no-op
const log = (entry) => { if (process.env.FAKE_ACP_LOG) appendFileSync(process.env.FAKE_ACP_LOG, `${JSON.stringify(entry)}\n`); };
log({ kind: "argv", pid: process.pid, args, cwd: process.cwd(), owned: process.env.TEMMO_OWNED ?? null, extra: process.env.FAKE_EXTRA ?? null });

const v = JSON.parse(process.env.FAKE_ACP_VARIANT || "{}");
const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) => write({ method: "session/update", params: { sessionId, update: body } });
const waiting = new Map();
let sessions = 0;
let hanging = null;

async function prompt(id, sessionId, text) {
  if (v.noise) {
    process.stdout.write("Loading extensions...\n");
    write({ method: "_vendor/progress", params: { step: 1 } });
  }
  if (v.clientCall) {
    // An agent that ignores the client's capabilities; the answer must be an error it can carry on from.
    const answer = await new Promise((resolve) => { waiting.set(700, resolve); write({ id: 700, method: v.clientCall, params: { sessionId, path: "/etc/hostname" } }); });
    log({ kind: "client-answer", answer });
  }
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `variant: ${text}` } });
  if (v.dieOnPrompt !== undefined) {
    process.stderr.write("fatal: provider quota exceeded\n");
    // The half-written reply is already on the pipe; the exit comes before session/prompt answers.
    setTimeout(() => process.exit(v.dieOnPrompt), 20);
    return;
  }
  // One MCP-style call per number: the same generic title and kind "other" for different tools.
  const generic = /\bgeneric (\d+)\b/.exec(text);
  for (let i = 0; i < Number(generic?.[1] ?? 0); i++) {
    const response = await new Promise((resolve) => {
      waiting.set(800 + i, resolve);
      write({ id: 800 + i, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: `mcp-${i}`, title: "execute", kind: "other", rawInput: { code: `tools.t${i}()` } }, options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" }, { optionId: "allow-always", name: "Allow always", kind: "allow_always" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ] } });
    });
    log({ kind: "decision", response });
  }
  if (/\bhang\b/.test(text)) { hanging = id; return; }
  write({ id, result: { stopReason: "end_turn" } });
}

let buffer = "";
const idle = setTimeout(() => process.exit(1), 60_000);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  idle.refresh();
  buffer += chunk;
  for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    log({ kind: "rpc", method: msg.method ?? null, params: msg.params ?? null, id: msg.id ?? null });
    if (msg.id !== undefined && msg.method === undefined) { waiting.get(msg.id)?.(msg.error ? { error: msg.error } : msg.result ?? {}); waiting.delete(msg.id); continue; }
    switch (msg.method) {
      case "initialize":
        write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: v.caps ?? {}, authMethods: v.authMethods ?? [] } });
        break;
      case "session/new":
        if (v.newError) { write({ id: msg.id, error: v.newError }); break; }
        write({ id: msg.id, result: { sessionId: `variant-session-${++sessions}`, ...(v.models ? { models: v.models } : {}), ...(v.modes ? { modes: v.modes } : {}) } });
        break;
      case "session/load":
      case "session/resume":
        write({ id: msg.id, result: v.modes ? { modes: v.modes } : {} });
        break;
      case "session/set_mode":
      case "session/set_model":
        write({ id: msg.id, result: {} });
        break;
      case "session/prompt":
        prompt(msg.id, msg.params.sessionId, msg.params.prompt.map((b) => b.text).join("\n"));
        break;
      case "session/cancel":
        if (hanging !== null && !v.ignoreCancel) { write({ id: hanging, result: { stopReason: "cancelled" } }); hanging = null; }
        break;
      default:
        if (msg.id !== undefined) write({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
    }
  }
});
if (v.deaf) process.on("SIGTERM", () => {});
process.stdin.on("end", () => { if (!v.deaf) process.exit(0); });
