// One ACP connection: newline-delimited JSON-RPC 2.0 over a child's stdio. Moved out of runner/adapters/cursor.mjs.
import { spawn, type ChildProcess } from "node:child_process";

// oxlint-disable-next-line typescript/no-explicit-any -- JSON-RPC params and results are agent JSON read field by field
type Json = any;
type Waiter = { resolve: (value: Json) => void; reject: (error: Error) => void; timer: NodeJS.Timeout | null };

export interface AcpConnectOptions {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  log: (line: string) => void;
  onRequest: (message: Json) => void;
  onNotify: (method: string, params: Json) => void;
  // The agent's name in a log line, and what the exit error says exited ("cursor-agent", "cursor-agent acp").
  name: string;
  process?: string;
}

export interface AcpConnection {
  pid: number | undefined;
  readonly dead: Error | null;
  request(method: string, params: Json, timeoutMs?: number | null): Promise<Json>;
  notify(method: string, params: Json): void;
  reply(id: Json, result: Json): void;
  replyError(id: Json, code: number, message: string): void;
  kill(): void;
  closed: Promise<void>;
  child: ChildProcess;
}

// Bytes of the child's stderr kept for the error that ends the connection; enough for a provider's limit message.
const STDERR_TAIL_MAX = 4000;
// How long a child gets to exit on SIGTERM before SIGKILL.
const KILL_GRACE_MS = 2_000;

/** An ACP JSON-RPC error as an Error that keeps the envelope's code and data (a limit or auth error carries its detail there). */
export function acpError(error: Json): Error {
  const out: Json = new Error(error.message ?? "ACP error");
  // UNVERIFIED: which codes cursor-agent uses for a usage limit; the envelope is kept whole so a classifier can read it.
  if (error.code !== undefined) out.code = error.code;
  if (error.data !== undefined) out.data = error.data;
  return out;
}

/** The error for a child that exited: the exit status plus the tail of its stderr, where a startup refusal lands. */
export function exitError(what: string, code: number | null, signal: string | null, stderrTail: string): Error {
  const out: Json = new Error(`${what} exited (${signal ?? `code ${code}`})`);
  if (code !== null && code !== undefined) out.code = code;
  if (signal) out.signal = signal;
  const tail = String(stderrTail ?? "").trim();
  if (tail) out.stderr = tail;
  return out;
}

/** Everything an error carries, as one text for the limit classifier: its message, code, data and stderr tail. */
export function errorText(error: Json): string {
  const parts = [error?.message ?? String(error ?? "")];
  if (error?.code !== undefined) parts.push(typeof error.code === "object" ? JSON.stringify(error.code) : String(error.code));
  if (error?.data !== undefined) parts.push(typeof error.data === "string" ? error.data : JSON.stringify(error.data));
  if (error?.stderr) parts.push(String(error.stderr));
  return parts.filter(Boolean).join("\n");
}

/** Starts argv and speaks JSON-RPC with it; requests reject when the child exits, fails to start or the timeout passes. */
export function connect(argv: string[], { env, cwd, log, onRequest, onNotify, name, process: what = name }: AcpConnectOptions): AcpConnection {
  const child = spawn(argv[0], argv.slice(1), { env, cwd, shell: false, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map<number, Waiter>();
  let nextId = 1;
  let buffer = "";
  let dead: Error | null = null;
  // The last lines the child wrote to stderr, kept for the error that ends the connection (limit text lives here).
  let stderrTail = "";
  const keepStderr = (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_MAX); };
  let killTimer: NodeJS.Timeout | null = null;
  let settleExit!: () => void;
  const exited = new Promise<void>((resolve) => { settleExit = resolve; });
  // A sandbox's `exec` client is not the process holding the pipes once it is killed: the remote command inherits
  // them, so they are destroyed here or the runner never exits after a close.
  const destroyStreams = () => {
    for (const stream of [child.stdin, child.stdout, child.stderr]) if (!stream.destroyed) stream.destroy();
  };
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (line.trim()) dispatch(line);
    }
  });
  child.stderr.on("data", (chunk: string) => { keepStderr(chunk); for (const line of chunk.split("\n")) if (line.trim()) log(line.trimEnd()); });
  child.on("error", (error) => fail(error));
  child.on("exit", (code, signal) => { if (killTimer) clearTimeout(killTimer); fail(exitError(what, code, signal, stderrTail)); settleExit(); });

  function send(message: Json) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }
  function dispatch(line: string) {
    let message: Json;
    try { message = JSON.parse(line); } catch { log(`ignored non-JSON line from ${name}: ${line.slice(0, 200)}`); return; }
    if (message.method !== undefined && message.id !== undefined) return onRequest(message);
    if (message.method !== undefined) return onNotify(message.method, message.params ?? {});
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (waiter.timer) clearTimeout(waiter.timer);
    if (message.error) waiter.reject(acpError(message.error));
    else waiter.resolve(message.result);
  }
  function fail(error: Error) {
    if (dead) return;
    dead = error;
    for (const waiter of pending.values()) { if (waiter.timer) clearTimeout(waiter.timer); waiter.reject(error); }
    pending.clear();
  }

  return {
    pid: child.pid,
    get dead() { return dead; },
    request(method, params, timeoutMs) {
      if (dead) return Promise.reject(dead);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = timeoutMs ? setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs) : null;
        pending.set(id, { resolve, reject, timer });
        send({ id, method, params });
      });
    },
    notify: (method, params) => send({ method, params }),
    reply: (id, result) => send({ id, result }),
    replyError: (id, code, message) => send({ id, error: { code, message } }),
    kill: () => {
      child.kill("SIGTERM");
      destroyStreams();
      // An agent that ignores SIGTERM must not outlive its session.
      if (!killTimer && child.exitCode === null && child.signalCode === null) killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS).unref();
    },
    closed: exited,
    child,
  };
}
