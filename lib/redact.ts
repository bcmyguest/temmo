import { readFileSync } from "node:fs";

/**
 * Known secret values, masked before they reach the bus or a runner log. A seed is a value the host already holds: the
 * bus token file, a bus token in a project config, or an env var whose name says it is a secret. Masking is a plain
 * substring replace, so a secret the agent rebuilds from pieces is not caught.
 */
export const REDACTED = "[redacted]";

/** Shorter values are ignored: masking "ok" or "1234" would rewrite ordinary text. */
export const MIN_SECRET_LENGTH = 8;

// Token shapes worth masking wherever they appear; a value cut short by a line limit still matches its prefix.
const SECRET_SHAPES: ReadonlyArray<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, REDACTED],
  [/\beyJ[\w-]{8,}(?:\.[\w-]*){0,2}/g, REDACTED],
  // A bare lowercase username with no password, as in a git@ or root@ URL, is not a credential.
  [/(:\/\/)(?![a-z][a-z0-9-]*@)[^\s/@]+@/g, `$1${REDACTED}@`],
  [/\b(authorization["']?\s*[:=]\s*["']?(?:basic|bearer|token|digest)\s+|bearer\s+)[^\s"'\\]{8,}/gi, `$1${REDACTED}`],
  // A value counts only with a digit or mixed case, so "password: accountability" stays readable; the v flag lets (?-i:) stay case-sensitive under /i.
  [/((?:token|secret|passw(?:or)?d|api[_\-]?key|access[_\-]?key|private[_\-]?key|credentials?)\\?["']?\s*[=:]\s*\\?["']?)(?=[^\s"'\\\&,;]*(?:\d|(?-i:[a-z][A-Z]|[A-Z][a-z])))[^\s"'\\\&,;]{8,}/giv, `$1${REDACTED}`],
  [/(\s--?(?:token|secret|password|api-key)\s+["']?)[^\s"']{8,}/gi, `$1${REDACTED}`],
  [/(\s(?:-u|--user)\s+["']?[^\s:"']+:)[^\s"']+/g, `$1${REDACTED}`],
  // In a sentence only a value with a digit counts, so "the password is required" stays readable.
  [/(\b(?:token|secret|passw(?:or)?d|passphrase|api[ _-]?key) is\s+["'`]?)(?=[^\s"'`,;]*\d)[^\s"'`,;]{8,}/gi, `$1${REDACTED}`],
  [/(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b(?:\\\n|[^\n|;&]){0,300}?\s-p)(?:'[^'\n]+'|"[^"\n]+"|[^\s"']+)/g, `$1${REDACTED}`],
  [/(\b(?:set-)?cookie\\?["']?\s*:\s*\\?["']?)(?=[^\s=;"']{1,256}=)[^\r\n"'\\]{8,}/gi, `$1${REDACTED}`],
  [/(\b[A-Z][A-Z0-9_]*_AUTH\\?["']?\s*[=:]\s*\\?["']?)(?![/~.[])(?=[^\s"'\\&,;]*\d|[^\s"'\\&,;]{16})[^\s"'\\&,;]{8,}/g, `$1${REDACTED}`],
  // A bare _auth counts only with base64 padding, so code such as this._auth=provider stays.
  [/((?:\bnpm_config_|\/:|(?<![a-z0-9])(?=_auth\s*=\s*["']?[a-z0-9+/]{6,}=))_auth\s*=\s*["']?)[^\s"'\\&,;]{8,}/gi, `$1${REDACTED}`],
  [/(\bMYSQL_PWD=)(?:'[^'\n]+'|"[^"\n]+"|[^\s"';&|]+)/g, `$1${REDACTED}`],
  // An unquoted sshpass or redis-cli password needs a digit or a command after it, so prose about the flag stays.
  [/(\bsshpass(?:\s+-v)?\s+-p\s*)(?:'[^'\n]+'|"[^"\n]+"|(?=[^\s"']*\d|[^\s"']+\s+(?:ssh|scp|sftp|rsync)\s)[^\s"']+)/g, `$1${REDACTED}`],
  [/(\bredis-cli(?:\s+--?[\w-]{1,40}(?:\s+[^\s-]\S{0,200})?){0,10}?\s+-a\s+)(?:'[^'\n]+'|"[^"\n]+"|(?=[^\s"']*\d)[^\s"']+)/g, `$1${REDACTED}`],
  // Provider prefixes and structured shapes no row above covers.
  [/\b(?:sk_(?:live|test)_|rk_(?:live|test)_|whsec_)[A-Za-z0-9]{16,}/g, REDACTED],
  [/\b(?:bot)?\d{6,}:[A-Za-z0-9_-]{30,}/g, REDACTED],
  [/\bya29\.[A-Za-z0-9_-]{10,}/g, REDACTED],
  [/\bSG\.[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]{16,})?/g, REDACTED],
  [/\bhttps:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bhttps:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]{10,}/g, REDACTED],
  [/(\bAccountKey=)[A-Za-z0-9+/]{16,}={0,2}/gi, `$1${REDACTED}`],
  [/(\b(?:docker|podman)\s+login\b[^\n]{0,200}?\s(?:-p|--password)\s+)(?:"[^"\n]+"|'[^'\n]+'|[^\s"']+)/g, `$1${REDACTED}`],
  [/\bAAAA[A-Za-z0-9_-]{6,}:APA[A-Za-z0-9_-]{6,}/g, REDACTED],
  // After the value rows: it would mask a name such as npm_config__auth or hf_api_key and hide its value from the rows above.
  [/\b(?:gh[pousr]_|github_pat_|glpat-|npm_|hf_|xox[abeoprs]-|sk-|tk_|AIza)[\w-]{6,}/g, REDACTED],
  // Last, after the token row: before it, a token holding -AKIA masks only from AKIA on and leaves its prefix.
  [/\b(?:AKIA|ASIA)[A-Z0-9]{8,}/g, REDACTED],
];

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

/** text with the seeds and anything shaped like a credential masked: for text that leaves the harness it was written in. */
export function maskSecrets(text: string, seeds: readonly string[]): string {
  return SECRET_SHAPES.reduce((out, [shape, mask]) => out.replace(shape, mask), redactSecrets(text, seeds));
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
