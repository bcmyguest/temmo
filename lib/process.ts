import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename } from "node:path";

export interface HarnessProcess {
  pid: number;
  start: string;
  headless: boolean;
}

interface ProcessView {
  argv: string[];
  names: string[];
  script: string;
}

const MAX_DEPTH = 8;
// names: basenames of argv[0] and of the executable, which `exec -a` cannot change; script: argv[1] for a `node cli.js` start.
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime harness name
const MATCHERS: Record<string, (view: ProcessView) => boolean> = {
  claude: ({ names, script }) => names.some(n => n === "claude" || n === "claude.exe") || script.includes("/@anthropic-ai/claude-code/"),
  codex: ({ names, script }) => names.includes("codex") || script.includes("/@openai/codex/"),
  cursor: ({ argv, names }) =>
    // Grok Build runs the same harness adapter, and its process is `grok` (or under .grok/runtime), not cursor-agent.
    argv.some(arg => arg.includes("/cursor-agent/") || arg.includes("/.grok/")) || names.some(n => n === "grok"),
  // The OpenCode server process that runs the plugin; its argv[0] is "opencode" (verified on 2.2.5).
  opencode: ({ names }) => names.includes("opencode"),
  // pi runs as `node …/bin/pi` or through its pi-coding-agent package path.
  pi: ({ names, script }) => names.includes("pi") || script.includes("/@mariozechner/pi-coding-agent/"),
};

function stat(pid: number): { state: string; ppid: number; start: string } | null {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0], ppid: Number(fields[1]), start: fields[19] };
  } catch {
    return null;
  }
}

function argv(pid: number): string[] {
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"); } catch { return []; }
}

function exe(pid: number): string {
  try { return readlinkSync(`/proc/${pid}/exe`); } catch { return ""; }
}

// Arguments that run one prompt and exit; Codex takes its subcommands after its options, and its -p is --profile.
const ONE_SHOT = new Map([["codex", ["exec", "e", "review"]], ["opencode", ["run"]]]);
const PRINT = ["-p", "--print"];

function isHeadless(harness: string, args: string[]): boolean {
  return (ONE_SHOT.get(harness) ?? PRINT).some((arg) => args.includes(arg, 1));
}

/** Nearest ancestor that is the harness process, as {pid, start}; start is /proc stat field 22 so PID reuse is detectable. */
export function harnessProcess(harness: string, from: number = process.ppid): HarnessProcess | null {
  const matches: ((view: ProcessView) => boolean) | undefined = MATCHERS[harness];
  if (!matches) return null;
  for (let pid = from, depth = 0; pid > 1 && depth < MAX_DEPTH; depth++) {
    const info = stat(pid);
    if (!info) return null;
    const args = argv(pid);
    const binary = basename(exe(pid));
    // A node process also goes by its script's name, as a JS entry started through its bin symlink (`node …/bin/claude`).
    const names = [basename(args[0] || ""), binary, ...(binary.startsWith("node") ? [basename(args[1] || "")] : [])];
    // headless: a one-prompt run (`claude -p`, `codex exec`) that exits after one prompt and is never idle.
    if (matches({ argv: args, names, script: args[1] || "" })) return { pid, start: info.start, headless: isHeadless(harness, args) };
    pid = info.ppid;
  }
  return null;
}

/** The parent pid of a running process, or null when it is not running. */
export function parentPid(pid: number): number | null {
  return stat(pid)?.ppid ?? null;
}

/** The /proc start tick of a process, or null when it is not running. */
export function processStart(pid: number): string | null {
  return stat(pid)?.start ?? null;
}

/** Whether this exact process still runs; a killed one its parent has not reaped yet (state Z) does not. */
export function isRunning(proc: { pid?: unknown; start?: unknown } | null | undefined): boolean {
  if (!proc || !Number.isInteger(proc.pid)) return false;
  const now = stat(proc.pid as number);
  return now?.start === proc.start && now?.state !== "Z";
}

// SIGKILL in a /proc status signal mask: bit 9 - 1.
const KILL_BIT = 0x100n;

/** Whether the process was sent SIGKILL. On a busy CPU it can count as running for a second more; an unreadable one is not known to be. */
export function isKilled(pid: number): boolean {
  try {
    const pending = /^ShdPnd:\s*([0-9a-f]+)$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return pending !== undefined && (BigInt(`0x${pending}`) & KILL_BIT) !== 0n;
  } catch {
    return false;
  }
}

/**
 * Sends sig to every process in group pgid. OpenShell sandboxes refuse group signals with EPERM, so it then signals
 * each member found in /proc. Throws nothing: a group or member that already exited is skipped.
 */
export function signalGroup(pgid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(-pgid, sig);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return;
  }
  let entries: string[];
  try { entries = readdirSync("/proc"); } catch { return; }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let text: string;
    try { text = readFileSync(`/proc/${entry}/stat`, "utf8"); } catch { continue; } // it exited mid-scan
    // The pgid is the third field after comm, and comm may hold spaces and parentheses.
    if (text.slice(text.lastIndexOf(")") + 2).split(" ")[2] === String(pgid)) {
      try { process.kill(Number(entry), sig); } catch { /* it exited mid-kill */ }
    }
  }
}
