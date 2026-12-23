// Task words and states, rendered from the real modules: one name per status, one count of tasks not done, one card per state.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { projectViewCounts } from "../web/lib/selection.js";
import { COLUMNS, statusLabel } from "../web/lib/task-board.js";

const require = createRequire(import.meta.url);
const WEB = new URL("../web/", import.meta.url).pathname;
const NOW = 1_800_000_000_000;
await swc.loadBindings();
const cache = new Map();
const resolve = base => ["", ".tsx", ".ts", ".jsx", ".js"].map(ext => base + ext).find(file => existsSync(file) && !file.endsWith("/"));
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    filename: file, jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const local = id => {
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
    const found = base && resolve(base.replace(/\.m?js$/, ""));
    return found ? load(found) : require(id);
  };
  new Function("require", "exports", "module", code)(local, exports, { exports });
  return exports;
}
const { TaskBoard } = load(path.join(WEB, "app/tasks.jsx"));
const { TasksStrip } = load(path.join(WEB, "app/tasks-strip.tsx"));
const noop = () => {};
const task = (id, status, extra = {}) => ({ id, title: "Title " + id, status, priority: "P2", blockers: [], ...extra });
const board = tasks => renderToStaticMarkup(createElement(TaskBoard, { project: "demo", board: tasks, now: NOW, open: noop, compose: noop, inspect: noop, move: noop, renderWaiting: noop }));
const rowOf = (html, title) => html.split("<li").find(row => row.includes(title));

test("every status has one capitalized name", () => {
  assert.deepEqual(COLUMNS.map(statusLabel), ["Open", "Ready", "Building", "Review", "Blocked", "Done"]);
});

test("the strip and the Tasks badge count the same tasks: those not done", () => {
  const tasks = [task("a", "open"), task("b", "blocked"), task("c", "done"), task("d", "done")];
  assert.equal(projectViewCounts({ tasks: { tasks } }).tasks, 2);
  const html = renderToStaticMarkup(createElement(TasksStrip, { tasks, openTask: noop, openBoard: noop }));
  assert.match(html, /aria-label="2 tasks not done">2 not done</);
});

test("an Agenda row leaves out the status its group already says, and names a missing owner", () => {
  const html = board({ tasks: [task("run", "building"), task("own", "building", { owner: "codex#1111222233334444" }), task("next", "decided")] });
  assert.doesNotMatch(rowOf(html, "Title run"), />Building</);
  assert.match(rowOf(html, "Title run"), /no owner/);
  assert.doesNotMatch(rowOf(html, "Title own"), /no owner/);
});

test("a task in review that needs no verdict says so and why", () => {
  const review = { submission: "s", commit: "739a5300e46b", branch: "b", files: [], insertions: 1, deletions: 0, at: 1, check: { code: 0, text: "" } };
  const html = board({ tasks: [task("none", "review"), task("done", "review", { review: { ...review, decision: { action: "accept" } } }), task("moved", "review", { review: { ...review, stale: true } }), task("open", "review", { review })] });
  assert.match(rowOf(html, "Title none"), /Review · no action for you: no build was submitted/);
  assert.match(rowOf(html, "Title done"), /Review · no action for you: the build was accepted/);
  assert.match(rowOf(html, "Title moved"), /Review · no action for you: the branch moved/);
  assert.doesNotMatch(rowOf(html, "Title open"), /no action for you/);
});

test("loading, empty and unreadable each show one card that says what to do", () => {
  assert.match(board(null), /role="status"[^>]*>.*Reading the task store for demo\./);
  assert.match(board({ tasks: [] }), /No tasks yet<\/p>File one with <span[^>]*>temmo task add</);
  const broken = board({ tasks: [], error: "Unexpected token" });
  assert.match(broken, /role="alert"[^>]*><p[^>]*>Task store is invalid<\/p>Unexpected token\..*Task questions and builds cannot be answered until then\./);
  assert.doesNotMatch(broken, /No tasks yet|last good copy/);
});
