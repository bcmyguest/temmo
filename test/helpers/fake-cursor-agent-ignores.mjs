#!/usr/bin/env node
// A deaf fake cursor-agent for cursor-interrupt-kill tests: answers initialize and session/new, hangs on a "hang"
// prompt, and ignores session/cancel and SIGTERM, so a test can prove the adapter kills an agent that ignores an
// interrupt. Its argv, with the pid, goes to FAKE_CURSOR_LOG as one JSON line.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (!args.length) process.exit(0); // loaded by the test glob; no argv means no-op
const log = (entry) => { if (process.env.FAKE_CURSOR_LOG) appendFileSync(process.env.FAKE_CURSOR_LOG, `${JSON.stringify(entry)}\n`); };
log({ kind: "argv", pid: process.pid, args, cwd: process.cwd(), owned: process.env.TEMMO_OWNED ?? null });

const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const SESSION = "deaf-cursor-session";

let buffer = "";
// Exits 1 after this long with no stdin, so a session a failed test left open cannot keep the test file running.
const IDLE_EXIT_MS = Number(process.env.FAKE_CURSOR_IDLE_MS) || 60_000;
const idleExit = () => { process.stderr.write("deaf fake cursor agent: idle; a session was left open\n"); process.exit(1); };
// Kept alive by the idle timer: the agent stays up through SIGTERM and closed pipes until the adapter's SIGKILL.
let idle = setTimeout(idleExit, IDLE_EXIT_MS);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  clearTimeout(idle);
  idle = setTimeout(idleExit, IDLE_EXIT_MS);
  buffer += chunk;
  for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    log({ kind: "rpc", method: msg.method ?? null, params: msg.params ?? null, id: msg.id ?? null });
    switch (msg.method) {
      case "initialize":
        write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
        break;
      case "session/new":
        write({ id: msg.id, result: { sessionId: SESSION } });
        break;
      case "session/prompt": {
        // A "hang" prompt never answers: the run stays open until something else ends it.
        const text = (msg.params?.prompt ?? []).map((block) => block.text).join("\n");
        if (!/\bhang\b/.test(text)) write({ id: msg.id, result: { stopReason: "end_turn" } });
        break;
      }
      case "session/cancel":
        // Ignored on purpose: this agent never ends its run.
        break;
      default:
        if (msg.id !== undefined) write({ id: msg.id, error: { code: -32601, message: `unknown ${msg.method}` } });
    }
  }
});
// Deaf as well as cancel-ignoring: only the adapter's SIGKILL after its cancel grace ends this process.
process.on("SIGTERM", () => {});
process.stdin.on("end", () => {});
