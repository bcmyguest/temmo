// What a first prompt may hold: one limit for every start path, and the byte limits of the ways it travels.
import { MAX_BODY_CHARS, SEND_MAX_BYTES } from "./config.ts";

// The caller's text only: the notes temmo adds to a first prompt come on top.
export const PROMPT_MAX_CHARS = MAX_BODY_CHARS;
// A waiting role gets its brief as one message, so the envelope's other fields need room under SEND_MAX_BYTES.
const BRIEF_MAX_BYTES = SEND_MAX_BYTES - 1000;
// OpenShell 0.1.9 refuses a longer exec argument (MAX_EXEC_ARG_LEN in its grpc/validation.rs).
const OPENSHELL_ARG_MAX_BYTES = 32 * 1024;

/** The prompt trimmed, or an error message: 1 to PROMPT_MAX_CHARS characters, no NUL, and no leading "-" that a CLI could read as a flag. */
export function checkPrompt(prompt: unknown): { text: string; error?: undefined } | { error: string; text?: undefined } {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.trim().length > PROMPT_MAX_CHARS) return { error: `Enter a first prompt of 1–${PROMPT_MAX_CHARS} characters` };
  const text = prompt.trim();
  if (text.includes("\0")) return { error: "The prompt contains a NUL character" };
  if (text.startsWith("-")) return { error: "The prompt cannot start with \"-\"" };
  return { text };
}

/** Throws before anything is written when a role's brief does not fit one prompt or message. */
export function checkBrief(text: string): string {
  const checked = checkPrompt(text);
  if (checked.error) throw new Error(`role brief: ${checked.error}`);
  const bytes = Buffer.byteLength(JSON.stringify(checked.text));
  if (bytes > BRIEF_MAX_BYTES) throw new Error(`role brief: ${bytes} encoded bytes is over the ${BRIEF_MAX_BYTES} one message takes`);
  return checked.text as string;
}

/** Why the shared OpenShell sandbox cannot take these arguments, or "". */
export function sandboxArgRefusal(args: string[]): string {
  const widest = Math.max(...args.map((arg) => Buffer.byteLength(arg)));
  return widest > OPENSHELL_ARG_MAX_BYTES ? `The first prompt and its notes are ${widest} bytes; the shared OpenShell sandbox takes ${OPENSHELL_ARG_MAX_BYTES}. Shorten it, or start in a folder or worktree` : "";
}
