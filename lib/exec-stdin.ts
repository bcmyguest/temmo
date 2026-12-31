// The stdin budget of one long-lived `openshell sandbox exec`: the client takes 4 MiB in its whole life, then drops what
// crosses and exits 1 (openshell 0.1.9, measured 2026-12-31). The meter counts first, so the runner can reopen in time.
import type { ChildProcess } from "node:child_process";

export const EXEC_STDIN_MAX = 4 * 1024 * 1024;
// Kept free at a turn's start for its steers and approval answers: the largest of 3,084 real turns needed 122 KB (2026-12-31).
export const TURN_SPARE = 1024 * 1024;
// What a frame adds around its text: the JSON envelope and a session's self note.
export const FRAME_SPARE = 16 * 1024;
// Kept for the short errors that replace run_code answers over the limit, one per call at most.
const ERRORS_SPARE = 64 * 1024;

/** `full`: a write was refused and the client killed. `fits`: whether `bytes` more leave `spare` free. */
export type StdinMeter = { readonly full: boolean; fits(bytes: number, spare?: number): boolean };

/** The bytes a text takes inside a JSON frame. */
export const jsonBytes = (text: string): number => Buffer.byteLength(JSON.stringify(text));

/** Counts what is written to an exec client's stdin; a write that would cross the limit is refused whole and ends the client. */
export function limitStdin(child: ChildProcess): StdinMeter {
  const stdin = child.stdin as NonNullable<ChildProcess["stdin"]>;
  const write = stdin.write.bind(stdin) as (...args: unknown[]) => boolean;
  let used = 0;
  let full = false;
  stdin.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const bytes = Buffer.byteLength(chunk);
    if (!full && used + bytes <= EXEC_STDIN_MAX) {
      used += bytes;
      return write(chunk, ...rest);
    }
    full = true;
    const done = rest.at(-1);
    if (typeof done === "function") done(new Error("the OpenShell connection took its 4 MiB of input"));
    child.kill("SIGTERM");
    return false;
  }) as typeof stdin.write;
  return {
    get full() { return full; },
    fits: (bytes, spare = 0) => !full && used + bytes + spare <= EXEC_STDIN_MAX,
  };
}

/** Writes run_code's JSON lines to an exec client; an answer that no longer fits goes out as a plain error in its place. */
export function answerWriter(child: ChildProcess): (message: { id?: unknown; error?: unknown }) => void {
  child.stdin?.on("error", () => {});
  const meter = limitStdin(child);
  return (message) => {
    const line = `${JSON.stringify(message)}\n`;
    const fits = meter.fits(Buffer.byteLength(line), message.error === undefined ? ERRORS_SPARE : 0);
    child.stdin?.write(fits ? line : `${JSON.stringify({ id: message.id, error: "the answer is too large: one program may read 4 MiB in all; ask for less" })}\n`);
  };
}
