import { stripVTControlCharacters } from "node:util";
import { redactSecrets } from "./redact.ts";

const LINE_MAX = 320;
const PAGE_ERRORS_LISTED = 3;
// Playwright errors open with the call that failed ("page.goto: "), all others with their class.
const THROWN = /^(?:\w*Error(?: \[\w+\])?|(?:page|locator|browser|browserType)\.\w+): .+/gm;
// What tools/smoke-ui.mjs prints for the page's own errors; anything else on the console may quote a message.
const PAGE_ERROR = /^(?:pageerror: |\d{3} https?:|Failed to load resource: )/;
const plain = (text = "") => stripVTControlCharacters(text).replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1");
const NOT_AN_ERROR = /^(?:note: |no errors$|$)/;

/**
 * Why the UI verify failed, on one line: the check that threw and where, else the errors the page raised. Page text, compared
 * values and other console output may quote a message, so they are left out; URLs lose their query and known secrets are masked.
 */
export function verifyFailure({ status, stdout, stderr }: { status: number | null; stdout?: string; stderr?: string }, seeds: readonly string[]): string {
  const exited = `UI verify exited ${status}`;
  const why = thrown(plain(stderr)) || pageErrors(plain(stdout));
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
