// A gh on PATH that answers the two calls lib/pr-comments.ts makes from a JSON file, and logs each call's arguments.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One review thread as GitHub's GraphQL API returns it. */
export function reviewThread(comments, extra = {}) {
  return {
    isResolved: false, isOutdated: false, path: "src/a.ts", line: 12, startLine: 11, originalLine: 12, originalStartLine: 11, diffSide: "RIGHT", ...extra,
    comments: { pageInfo: { hasNextPage: false }, nodes: comments.map(([id, login, body, more]) => ({
      id, url: "https://github.com/o/r/pull/812#" + id, body, createdAt: "2026-12-20T10:00:00Z", isMinimized: false, state: "SUBMITTED",
      author: { login, __typename: "User" }, ...more })) },
  };
}

/** Installs the fake in dir; set() replaces what it answers: { threads, state, more, fail, permissions }. */
export function fakeGh(dir) {
  const bin = join(dir, "fake-gh");
  mkdirSync(bin, { recursive: true });
  const answers = join(bin, "answers.json");
  const log = join(bin, "calls.log");
  writeFileSync(log, "");
  writeFileSync(join(bin, "gh"), `#!${process.execPath}
const { readFileSync, appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const { threads = [], state = "OPEN", more = false, fail, permissions = {} } = JSON.parse(readFileSync(${JSON.stringify(answers)}, "utf8"));
const end = text => { console.error(text); process.exit(1); };
if (fail) end(fail);
if (args[1] === "graphql") console.log(JSON.stringify({ data: { repository: { pullRequest: { state, reviewThreads: { pageInfo: { hasNextPage: more }, nodes: threads } } } } }));
else {
  const permission = permissions[/collaborators\\/([^/]+)\\/permission/.exec(args[1])[1]];
  permission ? console.log(permission) : end("gh: Not Found (HTTP 404)");
}
`, { mode: 0o755 });
  const set = value => writeFileSync(answers, JSON.stringify(value));
  set({});
  return { bin, set, calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
}
