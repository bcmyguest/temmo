// The cards that wait on the operator, rendered from the real modules: their words, their one row of controls and who asked.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as a2ui from "../web/lib/a2ui.js";
import { runOperations, runOutcome } from "../web/lib/a2ui-run.js";
import { runSummary } from "../web/lib/run-row.ts";

const require = createRequire(import.meta.url);
const WEB = new URL("../web/", import.meta.url).pathname;
const NOW = 1_800_000_000_000;
const ASKER = "claude#aabbccddeeff0011";
const packet = {
  submission: "sub-1", commit: "739a5300e46bf0f7f12304fd97ad4153e73687d8", base: "6".repeat(40), branch: "builder/smoke-task",
  criteria: "Add one line to notes.md.", check: { code: 0, text: "" },
  files: [{ path: "notes.md", insertions: 1, deletions: 0 }], insertions: 1, deletions: 0, more: 0, at: 1,
  stale: false, diff: "/api/review-diff?project=demo&id=smoke-task&submission=sub-1",
};
const reviewed = { id: "smoke-task", title: "Smoke task", status: "review", owner: "codex#1111222233334444", blockers: [], review: packet };
const asked = { id: "alpha", title: "Alpha", status: "open", blockers: [], question: { text: "Ship it?", by: ASKER, at: NOW - 240_000, options: ["Yes", "No"] } };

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
const { ReviewTask, TaskQuestionCard } = load(path.join(WEB, "app/tasks.jsx"));
const { DecisionQueue } = load(path.join(WEB, "app/decisions.jsx"));

const html = (component, props) => renderToStaticMarkup(createElement(component, props));
const queue = (...items) => html(DecisionQueue, { now: NOW, seen: new Set(), action: () => {}, openTask: () => {}, TaskQuestionCard, ReviewTask,
  decisions: items.map((item, i) => ({ project: "demo", key: "k" + i, from: ASKER, time: (NOW - 240_000) / 1000, ...item })) });
const buttons = markup => [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(match => match[1].replace(/<[^>]+>/g, ""));
const labels = operations => operations.find(op => op.updateComponents).updateComponents.components.filter(part => part.id.endsWith("-label")).map(part => part.text);

test("a review card has one row of controls: Accept build, Return, View the diff", () => {
  const card = html(ReviewTask, { task: reviewed, review: packet, decide: () => {}, age: "4m" });
  assert.deepEqual(buttons(card), ["Accept build", "Return", "View the diff"]);
  assert.doesNotMatch(card, /What should change\?/, "Return opens the note field");
  assert.equal(card.match(/739a530/g).length, 1, "the commit prints once");
  assert.match(card.replace(/<[^>]+>/g, ""), /on builder\/smoke-task · built by codex#1111222233334444 · 4m ago/);
});

test("a review that takes no verdict offers only its diff and has no accent border", () => {
  for (const review of [{ ...packet, stale: true }, { ...packet, decision: { action: "accept", at: 2, by: "operator" } }]) {
    const card = html(ReviewTask, { task: reviewed, review, decide: () => {} });
    assert.deepEqual(buttons(card), ["View the diff"]);
    assert.doesNotMatch(card, /border-primary/);
  }
});

test("every waiting card says who asked and when inside the card, and answers with one verb", () => {
  const page = queue(
    { kind: "TaskQuestion", taskRow: asked, task: { id: "alpha", title: "Alpha", priority: "P2" } },
    { kind: "Question", question: "123456789abc", body: "Merge now?" },
    { kind: "Approval", approval: { id: "abcdefabcdef", harness: "claude", tool: "mcp__temmo__send", summary: "mcp__temmo__send: hello", state: "pending" } },
  );
  assert.equal(page.replace(/<[^>]+>/g, "").match(new RegExp(`asked by ${ASKER} · 4m ago`, "g")).length, 3);
  assert.doesNotMatch(page, /Waiting 4m/);
  assert.equal(buttons(page).filter(name => name === "Answer").length, 2);
  assert.doesNotMatch(page, />(Decide|Submit)</);
  assert.doesNotMatch(page, /bg-primary\/5/, "a waiting card keeps the plain card fill");
  assert.match(page, /Permission · Send/);
  assert.doesNotMatch(page, /asks permission/);
  assert.match(page, /<section aria-label="Decisions"/);
});

test("a run request is run or denied", () => {
  assert.match(queue({ kind: "RunRequest" }), /run or deny it/);
  const request = { id: "a".repeat(24), status: "pending", expiresAt: NOW + 1, reason: "r", session: ASKER, cwd: "/", script: "ls", sha256: "0".repeat(64) };
  assert.deepEqual(labels(runOperations(request, NOW)), ["Run", "Deny"]);
  assert.equal(runOutcome({ status: "rejected", by: "operator" }), "Denied · operator");
  assert.equal(runSummary([{ status: "rejected" }]), "1 denied");
});

test("question surfaces answer with Answer, and a closed request says what happened", () => {
  assert.deepEqual(labels(a2ui.questionOperations("123456789abc", "Ship it?")), ["Answer"]);
  const choice = { id: "abcdefabcdef", harness: "claude", state: "pending", questions: [{ question: "Which?", options: [{ label: "A" }] }] };
  assert.deepEqual(labels(a2ui.approvalOperations(choice, NOW)), ["Answer"]);
  assert.match(a2ui.CLOSED_REQUEST ?? "", /^Already answered or expired\. Nothing was sent\./);
});
