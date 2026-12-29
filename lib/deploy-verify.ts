import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { redactSecrets } from "./redact.ts";

const LINE_MAX = 320;
const PAGE_ERRORS_LISTED = 3;
// Playwright errors open with the call that failed ("page.goto: "), all others with their class.
const THROWN = /^(?:\w*Error(?: \[\w+\])?|(?:page|locator|browser|browserType)\.\w+): .+/gm;
// What tools/smoke-ui.mjs prints for the page's own errors; anything else on the console may quote a message.
const PAGE_ERROR = /^(?:pageerror: |\d{3} https?:|Failed to load resource: )/;
const URL_QUERY = /(https?:\/\/[^\s?#]+)[?#]\S*/g;
const NOT_AN_ERROR = /^(?:note: |no errors$|$)/;

// A symlinked HOME also appears as the folder it points at, so both forms are shortened.
const plain = (home: string, text = "") => {
  const stripped = stripVTControlCharacters(text).replace(URL_QUERY, "$1");
  let done = tildeHome(stripped, home);
  try {
    const real = realpathSync(home);
    if (real !== home) done = tildeHome(done, real);
  } catch { /* a home that does not exist has no other form to match */ }
  return done;
};

/** Writes the home folder as ~, and leaves a folder whose name only starts the same. A trailing slash on home is not part of it. */
function tildeHome(text: string, home: string): string {
  const base = home.replace(/\/+$/, "");
  if (base.length < 2) return text;
  return text.split(base).reduce((done, rest) => done + (/^[\w.-]/.test(rest) ? base : "~") + rest);
}

/**
 * Why the UI verify failed, on one line: the check that threw and where, else the errors the page raised. Page text, compared
 * values and other console output may quote a message, so they are left out; URLs lose
 * their query, the home folder reads ~ and known secrets are masked.
 */
export function verifyFailure({ status, stdout, stderr }: { status: number | null; stdout?: string; stderr?: string }, seeds: readonly string[], home = homedir()): string {
  const exited = `UI verify exited ${status}`;
  const why = thrown(plain(home, stderr)) || pageErrors(plain(home, stdout));
  if (!why) return exited;
  const line = redactSecrets(`${exited}: ${why}`, seeds);
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

function thrown(stderr: string): string {
  const last = [...stderr.matchAll(THROWN)].pop();
  if (!last) return "";
  const rest = stderr.slice(last.index);
  const waited = /^\s*- (waiting for .+)$/m.exec(rest)?.[1];
  const at = /([\w-]+\.mjs:\d+):\d+/.exec(rest)?.[1];
  return [last[0], waited, at && `(${at})`].filter(Boolean).join(" ");
}

function pageErrors(stdout: string): string {
  const lines = stdout.split(/^text:/m)[0].split("\n").map((line) => line.trim()).filter((line) => !NOT_AN_ERROR.test(line));
  const known = lines.filter((line) => PAGE_ERROR.test(line));
  const others = lines.length - Math.min(known.length, PAGE_ERRORS_LISTED);
  return [...known.slice(0, PAGE_ERRORS_LISTED), others ? `${others} other console error${others > 1 ? "s" : ""}` : ""].filter(Boolean).join("; ");
}
