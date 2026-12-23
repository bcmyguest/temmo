import { readFileSync } from "node:fs";

/**
 * Known secret values, masked before they reach the bus or a runner log. A seed is a value the host already holds: the
 * bus token file, a bus token in a project config, or an env var whose name says it is a secret. Masking is a plain
 * substring replace, so a secret the agent rebuilds from pieces is not caught.
 */
export const REDACTED = "[redacted]";

/** Shorter values are ignored: masking "ok" or "1234" would rewrite ordinary text. */
export const MIN_SECRET_LENGTH = 8;

const CREDENTIAL = "(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key)";
const QUOTED_CREDENTIAL = new RegExp(`(${CREDENTIAL}["']\\s*:\\s*["'])[^"']+`, "gi");
// A bare value counts only at 8 characters with a digit, so "the token: a basic idea" stays readable.
const NAMED_CREDENTIAL = new RegExp(`(${CREDENTIAL}\\s*:\\s*["']?|--${CREDENTIAL}\\s+["']?)(?=[^\\s"',;]*\\d)[^\\s"',;]{8,}`, "gi");
const TOKEN_PREFIX = /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|sk-)[\w-]{16,}/g;
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL/;
// A variable naming a file, path or directory holds a location, not the secret: its value is not a seed.
const LOCATION_NAME = /_(FILE|PATH|DIR)$/;

function readTrimmed(file: string): string {
  try { return readFileSync(file, "utf8").trim(); } catch { return ""; }
}

/** The seeds for one env: secret-named env values, the token files' contents and any extra values, deduplicated and long enough to mask. */
export function secretSeeds(env: NodeJS.ProcessEnv, tokenFiles: ReadonlyArray<string | undefined>, values: ReadonlyArray<unknown> = []): string[] {
  const raw: unknown[] = [];
  for (const [name, value] of Object.entries(env)) if (SECRET_NAME.test(name) && !LOCATION_NAME.test(name)) raw.push(value);
  for (const file of tokenFiles) if (file) raw.push(readTrimmed(file));
  raw.push(...values);
  const seeds = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const seed = value.trim();
    if (seed.length >= MIN_SECRET_LENGTH) seeds.add(seed);
  }
  return [...seeds];
}

/** text with every seed replaced by REDACTED; the longest seed goes first so a seed inside a longer one still masks the whole. */
export function redactSecrets(text: string, seeds: readonly string[]): string {
  let out = text;
  for (const seed of [...seeds].sort((a, b) => b.length - a.length)) {
    if (seed.length >= MIN_SECRET_LENGTH && out.includes(seed)) out = out.split(seed).join(REDACTED);
  }
  return out;
}

/** Text with the credentials a URL, header, query, flag, JSON or a known token prefix shows masked by shape, for values no seed names. */
export function maskCredentials(text: unknown): string {
  return String(text ?? "").replace(/\/\/[^/@\s]+@/g, "//***@")
    .replace(/(bearer\s+|(?:token|auth|key|secret|password)=)[^&\s"';,]+/gi, "$1***")
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:basic|token)\s+)[^\s"',;]+/gi, "$1***")
    .replace(QUOTED_CREDENTIAL, "$1***")
    .replace(NAMED_CREDENTIAL, "$1***")
    .replace(TOKEN_PREFIX, "***");
}

/** A line writer that masks each line with the seeds current at the time of the write. */
export function redactingLog(write: (line: string) => void, seeds: () => readonly string[]): (line: string) => void {
  return (line) => write(redactSecrets(line, seeds()));
}
