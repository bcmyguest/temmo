/**
 * Detects a prompt the operator queued in a session while its Stop hook waits in AFK mode.
 * - Claude Code appends {"type":"queue-operation","operation":"enqueue","content":"…"} to the transcript
 *   (Stop input transcript_path) when a typed or Remote Control prompt waits for the hook.
 * - Codex appends {"session_id","ts","text"} to $CODEX_HOME/history.jsonl when the user presses Enter.
 * Also detects a tool call that ended while its PermissionRequest hook waits (watchCall).
 * The formats are undocumented, so every failure means "nothing seen" (the wait goes on as before).
 * Nothing from these files is published.
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { operatorPrompt } from "./mode.ts";
// oxlint-disable-next-line typescript/no-explicit-any -- transcript JSONL entries; each field is checked before use
type Json = any;

const READ_MAX_BYTES = 4 * 1024 * 1024;
// How far before its hook started a call's own entry is looked for.
const CALL_LOOKBACK_BYTES = 1024 * 1024;

type QueueCheck = () => boolean;
/** True when queued content came from the operator. */
export function queuedByOperator(content: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof content === "string" && operatorPrompt(content, env);
}

// Bytes [from, to) of the file as text.
function readRange(path: string, from: number, to: number): string {
  const fd = openSync(path, "r");
  try {
    const data = Buffer.alloc(to - from);
    const n = readSync(fd, data, 0, data.length, from);
    return data.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * check() that reads the complete JSON lines appended to path since the watch began (or lookback bytes earlier) and
 * reports whether any satisfies match(entry). Null when the file is unreadable now.
 */
function watchAppended(path: string, match: (entry: Record<string, Json>) => boolean, lookback = 0): QueueCheck | null {
  let offset: number;
  try {
    offset = Math.max(0, statSync(path).size - lookback);
  } catch {
    return null;
  }
  let partial = "";
  return () => {
    try {
      const size = statSync(path).size;
      if (size < offset) { offset = size; partial = ""; }
      if (size === offset) return false;
      let from = offset;
      if (size - from > READ_MAX_BYTES) { from = size - READ_MAX_BYTES; partial = ""; }
      const lines = (partial + readRange(path, from, size)).split("\n");
      offset = size;
      partial = lines.pop() as string;
      for (const line of lines) {
        let entry: Json;
        try { entry = JSON.parse(line); } catch { continue; }
        if (entry && typeof entry === "object" && match(entry)) return true;
      }
      return false;
    } catch {
      return false;
    }
  };
}

/**
 * For a PermissionRequest hook: a check() reporting whether the call it asks about has a result in Claude's transcript.
 * A prompt rejected with typed feedback fires no hook event and leaves the hook running (measured on 2.1.353). The hook
 * input names no call id, so identical calls are told apart by time: one that ended before since is an earlier call,
 * one made after it a later call. Null when there is no readable transcript.
 */
export function watchCall(path: unknown, { tool, input, since }: { tool: unknown; input: unknown; since: number }): QueueCheck | null {
  if (typeof path !== "string" || !isAbsolute(path)) return null;
  const ended = new Map<string, boolean>();
  return watchAppended(path, (e) => {
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    const at = Date.parse(e.timestamp);
    for (const b of blocks) {
      if (b?.type === "tool_use" && b.name === tool && at <= since && isDeepStrictEqual(b.input, input)) ended.set(b.id, false);
      else if (b?.type === "tool_result" && ended.has(b.tool_use_id)) {
        if (at > since) ended.set(b.tool_use_id, true); else ended.delete(b.tool_use_id);
      }
    }
    return ended.size > 0 && [...ended.values()].every(Boolean);
  }, CALL_LOOKBACK_BYTES);
}

/**
 * For a Stop hook: a check() reporting whether the operator queued a prompt in this session since the watch began.
 * Claude reads transcript_path, Codex reads history.jsonl; other harnesses and unreadable files return null.
 */
export function watchQueue(host: string, input: { transcript_path?: unknown; session_id?: unknown } = {}, { env = process.env, now = Date.now }: { env?: NodeJS.ProcessEnv; now?: () => number } = {}): QueueCheck | null {
  // Grok arrives as host claude and appends {role:"user"} lines, not Claude queue-operation records.
  if (typeof env.GROK_HOOK_EVENT === "string" && env.GROK_HOOK_EVENT) {
    const path = input.transcript_path;
    if (typeof path !== "string" || !isAbsolute(path)) return null;
    return watchAppended(path, (e) => e.role === "user");
  }
  if (host === "claude") {
    const path = input.transcript_path;
    if (typeof path !== "string" || !isAbsolute(path)) return null;
    return watchAppended(path, (e) => e.type === "queue-operation" && e.operation === "enqueue" && queuedByOperator(e.content, env));
  }
  if (host === "codex") {
    const session = input.session_id;
    if (typeof session !== "string" || !session) return null;
    const startS = Math.floor(now() / 1000);
    const home = env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
    return watchAppended(join(home, "history.jsonl"),
      (e) => e.session_id === session && Number(e.ts) >= startS && queuedByOperator(e.text, env));
  }
  return null;
}
