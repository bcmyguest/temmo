// The Decision inbox lists task questions next to agent prompts. The task page draws the
// same items for its own project, and Home only points to the inbox. The snapshot carries task questions as taskDecisions.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test, after } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadProjects } from "../lib/config.ts";
import { addTask, askTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const require = createRequire(import.meta.url);
await swc.loadBindings();
async function load(file, dependencies) {
  const { code } = await swc.transform(readFileSync(new URL(file, import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const exports = {};
  new Function("require", "exports", code)(id => dependencies[id] ?? require(id), exports);
  return exports;
}
const { DecisionQueue, WaitingItem } = await load("../web/app/decisions.jsx", {
  "@/components/ui/button": { Button: "button" },
  "@/lib/task-board": { ageOf: () => "just now" },
  "@/lib/task-tags": { taskLink: (project, id) => "#" + project + "/" + id },
  "@/lib/selection": { selectionHash: () => "" },
  "@/lib/session-panel-route": { openSessionPick: () => ({}) },
  "./cards": { LegacyQuestionCard: ({ body, skip }) => [body, skip], LegacyApprovalCard: ({ approval, skip }) => [approval.summary, skip], SuspensionCard: () => "suspended" },
});
const { TaskBoard, TaskQuestionCard } = await load("../web/app/tasks.jsx", {
  "@/components/ui/badge": { Badge: ({ children }) => createElement("span", null, children) },
  "@/components/ui/button": { Button: ({ children, ...props }) => createElement("button", props, children) },
  "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  "@/lib/view-memory": { views: new Map() },
  "@/lib/task-board": {
    ageOf: () => "just now", boardClock: () => 1, columnsOf: list => [["open", list]], countsOf: () => ({}),
    COLUMNS: ["open"], FILTERS: ["all"], statusLabel: s => s,
  },
  "../../lib/task-order.mjs": { priorityOf: task => task.priority ?? "P2", sortTasks: list => list },
  "./outcomes": { OutcomeCards: () => null },
  "./task-graph": { TaskGraph: () => null },
});

const asked = { id: "alpha", title: "Alpha", status: "open", blockers: [], question: { text: "Ship it?", by: "claude#aabbccddeeff0011", at: 1000, options: ["Yes", "No"] } };

test("the inbox renders a task question with its answer card beside an agent question", () => {
  const html = renderToStaticMarkup(createElement(DecisionQueue, {
    now: 2000, seen: new Set(), action: () => {}, openTask: () => {},
    TaskQuestionCard: ({ task }) => createElement("p", { "data-task-card": task.id }, task.question.text),
    decisions: [
      { project: "demo", key: "q1", kind: "Question", from: "codex#1111222233334444", body: "Merge now?", time: 1 },
      { project: "demo", key: "task:alpha", kind: "TaskQuestion", from: asked.question.by, time: 1, body: "Ship it?", taskRow: asked,
        task: { id: "alpha", title: "Alpha", priority: "P2" } },
    ],
  }));
  assert.match(html, /aria-label="Decision inbox"/);
  assert.match(html, /Waiting on you · 2/);
  assert.match(html, /data-task-card="alpha"[^>]*>Ship it\?/);
  assert.match(html, /Merge now\?/);
  assert.equal((html.match(/>Skip</g) || []).length, 1, "a task question skips from its own card, not the row");
});

test("each task question renders exactly one answer card on the task page and in the detail view", () => {
  const other = { ...asked, id: "beta", title: "Beta", question: { ...asked.question, text: "Drop it?" } };
  const tasks = [asked, other];
  const waiting = tasks.map(task => ({ project: "demo", key: "task:" + task.id, kind: "TaskQuestion", from: task.question.by, time: 1, taskRow: task, task }));
  const page = props => renderToStaticMarkup(createElement(TaskBoard, { project: "demo", board: { tasks }, now: 1, waiting,
    renderWaiting: item => createElement(WaitingItem, { item, now: 1, action: () => {}, openTask: () => {}, TaskQuestionCard }),
    open: () => {}, compose: () => {}, inspect: () => {}, move: () => {}, ...props }));
  const cards = html => ({
    answerFields: [...html.matchAll(/aria-label="Answer for (\w+)"/g)].map(match => match[1]),
    decide: (html.match(/>Decide</g) || []).length,
    skip: (html.match(/>Skip</g) || []).length,
    choices: (html.match(/aria-label="Choices"/g) || []).length,
  });
  const agenda = page();
  assert.match(agenda, /Waiting on you · 2/);
  assert.deepEqual(cards(agenda), { answerFields: ["Alpha", "Beta"], decide: 2, skip: 2, choices: 2 });
  assert.deepEqual(cards(page({ taskId: "alpha", back: () => {} })), { answerFields: ["Alpha"], decide: 1, skip: 1, choices: 1 });
});

test("every snapshot carries open task questions as taskDecisions, and an answer clears them", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-one-place-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(path.join(home, "project"));
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root: path.join(home, "project"), project: "demo", url: fake.url, peers: "claude" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha" }, 1);
  addTask(doc, { id: "beta", title: "Beta" }, 1);
  askTask(doc, "alpha", { text: "Ship it?", options: ["Yes", "No"], by: "claude#aabbccddeeff0011" }, 2000);
  writeStore(taskStoreFile("demo", env), doc);
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const data = await stateWhere(ui, "view=home", d => d.taskDecisions?.length === 1, ctrl.signal);
  const [item] = data.taskDecisions;
  assert.deepEqual([item.kind, item.key, item.project, item.task.id, item.body, item.from], ["TaskQuestion", "task:alpha", "demo", "alpha", "Ship it?", "claude#aabbccddeeff0011"]);
  assert.equal(item.taskRow.question.options.length, 2);
  const base = "http://127.0.0.1:8795";
  const res = await ui.handle(new Request(base + "/api/decide", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ project: "demo", id: "alpha", answer: "Yes" }) }), "decide");
  assert.equal(res.status, 201);
  await stateWhere(ui, "view=home", d => d.taskDecisions?.length === 0, ctrl.signal);
});
