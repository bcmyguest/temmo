// Runs a short-lived command line tool under a time limit.
import { spawn } from "node:child_process";

export type Env = NodeJS.ProcessEnv;
export type Run = { code: number | null; stdout: string; stderr: string };
export type RunOptions = { env?: Env; cwd?: string; timeoutMs?: number; stdin?: string };

const SETUP_TIMEOUT_MS = 60_000;
// A process the killed tool left can hold its output open, and 'close' would wait for it forever: close it after this grace.
const KILL_GRACE_MS = 1_000;

/** Runs a short-lived tool to completion; never rejects, so a missing binary reports through `stderr`. */
export function runTool(bin: string, args: string[], { env, cwd, timeoutMs = SETUP_TIMEOUT_MS, stdin }: RunOptions = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env, cwd, shell: false, stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => { stdout += d; });
    child.stderr?.on("data", (d: string) => { stderr += d; });
    if (stdin !== undefined) { child.stdin?.on("error", () => {}); child.stdin?.end(stdin); }
    let grace: NodeJS.Timeout | undefined;
    const end = (code: number | null, error?: string) => {
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ code, stdout, stderr: error ?? (stderr || (grace ? `${bin} was killed after its ${timeoutMs} ms limit` : "")) });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      grace = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, KILL_GRACE_MS);
    }, timeoutMs);
    child.on("error", (error) => end(null, error.message));
    child.on("close", (code) => end(code));
  });
}
