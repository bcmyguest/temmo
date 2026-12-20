#!/usr/bin/env node
// Fake cursor-agent that replays the event order a real one sends (measured 2026-12-20 against cursor-agent
// 2026.12.15): tool_call with rawInput {}, then tool_call_update with the command, then a terminal update with
// rawOutput {exitCode, stdout, stderr}. "bare" finishes with no input at all; "ask" asks for permission first.
const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) => write({ method: "session/update", params: { sessionId, update: body } });
const args = process.argv.slice(2);
if (!args.length) process.exit(0);
if (args.at(-1) !== "acp") { process.stderr.write(`fake cursor-agent: unexpected argv ${args.join(" ")}\n`); process.exit(2); }

const SESSION = "fake-cursor-session";
let nextRequestId = 900;
const waiting = new Map();

async function askForCommand(sessionId, id) {
  const rpcId = nextRequestId++;
  const decision = new Promise((resolve) => waiting.set(rpcId, resolve));
  write({ id: rpcId, method: "session/request_permission", params: {
    sessionId,
    toolCall: { toolCallId: "call-1", title: "`ls -1 | head -3`", kind: "execute", status: "pending", rawInput: {} },
    options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" }],
  } });
  const response = await decision;
  write({ id, result: { stopReason: response.outcome?.outcome === "cancelled" ? "cancelled" : "end_turn" } });
}

async function prompt(id, sessionId, text) {
  if (/\bshell\b/.test(text)) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "call-1", title: "`ls -1 | head -3`", rawInput: { command: "ls -1 | head -3" } });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "in_progress" });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", rawOutput: { exitCode: 0, stdout: "AGENTS.md\nCLAUDE.md\n", stderr: "" } });
  }
  if (/\bbare\b/.test(text)) {
    // A read that finishes with no rawInput at all.
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-2", title: "Read", kind: "read", status: "pending", rawInput: {} });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "call-2", status: "completed", content: [{ type: "content", content: { type: "text", text: "file body" } }] });
  }
  if (/\bask\b/.test(text)) return askForCommand(sessionId, id);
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
    if (msg.id !== undefined && msg.method === undefined) { waiting.get(msg.id)?.(msg.result ?? {}); waiting.delete(msg.id); continue; }
    switch (msg.method) {
      case "initialize":
        write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
        break;
      case "session/new":
        write({ id: msg.id, result: { sessionId: SESSION } });
        break;
      case "session/prompt":
        prompt(msg.id, msg.params.sessionId, msg.params.prompt.map((b) => b.text).join("\n"));
        break;
      case "session/cancel":
        for (const [rpcId, resolve] of waiting) { resolve({ outcome: { outcome: "cancelled" } }); waiting.delete(rpcId); }
        break;
      default:
        if (msg.id !== undefined) write({ id: msg.id, error: { code: -32601, message: `unknown ${msg.method}` } });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
