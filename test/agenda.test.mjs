// The Agenda (web/app/tasks.jsx), the default task view: the waiting list first, then tasks by what they need.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const views = new Map();
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/tasks.jsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const dependencies = {
  "@/components/ui/badge": { Badge: ({ children }) => createElement("span", null, children) },
  "@/components/ui/button": { Button: ({ children, ...props }) => createElement("button", props, children) },
  "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  "@/lib/view-memory": { views },
  "@/lib/task-board": await import("../web/lib/task-board.js"),
  "../../lib/task-order.mjs": await import("../lib/task-order.ts"),
  "./outcomes": { OutcomeCards: () => null },
  "./task-graph": { TaskGraph: () => createElement("p", null, "graph") },
};
const exports = {};
new Function("require", "exports", code)(id => dependencies[id] ?? require(id), exports);
const { TaskBoard } = exports;

const task = (id, status, extra = {}) => ({ id, title: "Title " + id, status, blockers: [], updated: 1, ...extra });
const review = stale => ({ commit: "739a5300e46b", branch: "builder/x", files: [], check: { code: 0 }, stale });
const render = (tasks, props = {}) => renderToStaticMarkup(createElement(TaskBoard, { project: "demo", board: { tasks }, now: 5000,
  open: () => {}, compose: () => {}, inspect: () => {}, move: () => {}, renderWaiting: item => createElement("i", null, "item " + item.key), ...props }));
/** {group: its HTML} for each Agenda group in the page. */
const groupsOf = html => Object.fromEntries([...html.matchAll(/data-agenda-group="(\w+)".*?(?=<section|<\/section>)/g)].map(match => [match[1], match[0]]));

test("the Agenda is the default view: waiting first, then in progress, blocked, and a folded backlog and done", () => {
  const html = render([task("a", "building"), task("b", "review"), task("c", "blocked"), task("d", "open"), task("e", "decided"), task("f", "done"), task("g", "review", { review: review(true) })]);
  assert.match(html, /aria-pressed="true"[^>]*>Agenda</);
  assert.deepEqual([...html.matchAll(/aria-pressed="\w+"[^>]*>(\w+)</g)].map(match => match[1]), ["Agenda", "Board", "Graph", "Shipped"]);
  const groups = groupsOf(html);
  assert.deepEqual(Object.keys(groups), ["waiting", "progress", "blocked", "backlog", "done"]);
  assert.match(groups.waiting, /Nothing waits on you\./);
  assert.match(groups.progress, /In progress · 2/);
  assert.match(groups.blocked, /Blocked · 2/);
  assert.match(groups.blocked, /branch moved/);
  assert.match(groups.backlog, /aria-expanded="false".*Backlog · 2/);
  assert.match(groups.done, /aria-expanded="false".*Done · 1/);
  assert.doesNotMatch(groups.backlog, /Title d/);
});

test("the waiting group draws the items it is given, and a task answered there is not listed again", () => {
  const tasks = [task("asked", "open"), task("built", "review", { review: review(false) }), task("linked", "building")];
  const waiting = [{ key: "q", kind: "TaskQuestion", task: tasks[0] }, { key: "r", kind: "Review", task: tasks[1] }, { key: "p", kind: "Approval", task: tasks[2] }];
  const groups = groupsOf(render(tasks, { waiting }));
  assert.match(groups.waiting, /Waiting on you · 3/);
  assert.match(groups.waiting, /item q.*item r.*item p/);
  assert.deepEqual(Object.keys(groups), ["waiting", "progress"]);
  assert.match(groups.progress, /Title linked/, "an approval does not hide the task it mentions");
});

test("a long group shows its first rows with the full count and says how many more there are", () => {
  const groups = groupsOf(render(Array.from({ length: 33 }, (_, i) => task("t" + i, "blocked"))));
  assert.match(groups.blocked, /Blocked · 33/);
  assert.equal(groups.blocked.match(/<li/g).length, 5);
  assert.match(groups.blocked, />Show 20 more of 28</);
});

test("a remembered view opens again, and a task link opens the task with its question answerable", () => {
  views.set("task view demo", "graph");
  assert.match(render([task("a", "open")]), /<p>graph<\/p>/);
  views.clear();
  const asked = task("a", "open", { question: { text: "Ship it?", by: "claude#1", at: 1000 } });
  const detail = render([asked], { taskId: "a", back: () => {} });
  assert.match(detail, /item task:a/);
  assert.doesNotMatch(detail, /data-agenda/);
});

test("the Agenda says when tasks are loading, missing or unreadable", () => {
  assert.match(render([], { board: null }), /Reading the task store for/);
  assert.match(render([]), /No tasks yet/);
  const broken = render([], { board: { tasks: [], error: "Unexpected token" } });
  assert.match(broken, /Task store is invalid<\/p>Unexpected token\./);
  assert.doesNotMatch(broken, /No tasks yet/);
});
