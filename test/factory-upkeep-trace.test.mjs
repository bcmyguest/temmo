// The factory's upkeep child patterns (docs, ux, scout): they parse, trace to done, and the PM calls each and gets the run back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileTrace } from "../lib/pattern-compiler.ts";
import { BUILT_IN_PATTERNS } from "../lib/catalog/patterns.ts";
import { parseDot } from "../lib/catalog/dot.ts";
import { REVIEWER_ROLE } from "../lib/merge-sweep.ts";

const UPKEEP = { docs: "auditor", ux: "walker", scout: "scout" };
const def = (name) => {
  const pattern = BUILT_IN_PATTERNS[name];
  return { name, roles: pattern.roles.map((role) => ({ ...role })), handoffs: pattern.handoffs.map((handoff) => ({ ...handoff })) };
};
const dot = (name) => parseDot(readFileSync(new URL(`../lib/team-templates/${name}/team.dot`, import.meta.url), "utf8"));
const at = (role, index, event) => ({ role, index, event });
const entered = (log) => log.steps.filter((step) => step.step === "enter" || step.step === "done").map((step) => (step.step === "done" ? "done" : `${step.role}#${step.index}`));
const closedRound = ["backlog ready", ...[0, 1, 2].map((index) => at("lane", index, "round over"))];

test("docs, ux and scout parse as built-in patterns that land a PR", () => {
  for (const [name, worker] of Object.entries(UPKEEP)) {
    const team = dot(name);
    assert.equal(team.name, name);
    assert.equal(team.landing, "pr", name);
    assert.deepEqual(team.nodes.map((node) => node.id), [worker, REVIEWER_ROLE], name);
    assert.ok(BUILT_IN_PATTERNS[name], `${name} is a built-in pattern`);
  }
});

test("docs, ux and scout: the reviewer approves on the run's own task, and a capped edge overflows instead of waiting on the operator", () => {
  for (const [name, worker] of Object.entries(UPKEEP)) {
    const team = dot(name);
    const prompt = (id) => team.nodes.find((node) => node.id === id).prompt;
    assert.match(prompt(worker), new RegExp(`Create ${name}-<date> with task_update create=true`));
    assert.match(prompt(REVIEWER_ROLE), new RegExp(`'approved <head sha>' on the ${name}-<date> task`));
    for (const edge of team.edges.filter((edge) => edge.cap)) assert.ok(edge.overflow, `${name}: ${edge.from} -> ${edge.to} overflows`);
  }
});

test("docs and ux: approved, rejected after two rounds of changes, or clean with nothing to fix", () => {
  for (const [name, worker] of Object.entries({ docs: "auditor", ux: "walker" })) {
    assert.deepEqual(entered(compileTrace(def(name), ["ready for review", "approved"])), [`${worker}#0`, "reviewer#0", "done"]);
    assert.deepEqual(entered(compileTrace(def(name), ["clean"])), [`${worker}#0`, "done"]);
    const rejected = compileTrace(def(name), ["ready for review", "changes", "ready for review", "changes", "ready for review", "changes"]);
    assert.equal(rejected.status, "done", name);
    assert.deepEqual(entered(rejected).slice(-2), ["reviewer#0", "done"]);
  }
});

test("scout: the note goes to review and ends approved or rejected", () => {
  assert.deepEqual(entered(compileTrace(def("scout"), ["ready for review", "changes", "ready for review", "approved"])), ["scout#0", "reviewer#0", "scout#0", "reviewer#0", "done"]);
  assert.equal(compileTrace(def("scout"), ["ready for review", "rejected"]).status, "done");
  assert.equal(compileTrace(def("scout"), ["clean"]).status, "refused");
});

test("factory: the PM calls docs, ux and scout as child runs and gets the run back on done or failed", () => {
  const factory = def("factory");
  for (const name of Object.keys(UPKEEP)) {
    assert.equal(factory.roles.find((role) => role.id === name).pattern, name);
    for (const event of ["done", "failed"]) assert.ok(factory.handoffs.some((h) => h.from === name && h.to === "pm" && h.on === event), `${name} -> pm on ${event}`);
    assert.ok(factory.handoffs.some((h) => h.from === "pm" && h.to === name && h.on === `${name} due`), `pm -> ${name} on ${name} due`);
  }
  const log = compileTrace(factory, [
    ...closedRound,
    at("pm", 0, "release due"), at("release", 0, "done"),
    at("pm", 0, "docs due"), at("docs", 0, "done"),
    at("pm", 0, "ux due"), at("ux", 0, "failed"),
    at("pm", 0, "scout due"), at("scout", 0, "done"),
    at("pm", 0, "direction due"), at("ceo", 0, "course set"),
    at("pm", 0, "backlog ready"),
  ]);
  assert.equal(log.status, "running");
  const steps = entered(log);
  assert.deepEqual(steps.slice(steps.indexOf("release#0"), steps.indexOf("release#0") + 11), ["release#0", "pm#0", "docs#0", "pm#0", "ux#0", "pm#0", "scout#0", "pm#0", "ceo#0", "pm#0", "lane#0"]);
});

test("factory: no lane claims while a docs, ux or scout child holds the run", () => {
  for (const name of Object.keys(UPKEEP)) {
    const log = compileTrace(def("factory"), [...closedRound, at("pm", 0, `${name} due`), at("lane", 0, "claimed")]);
    assert.equal(log.status, "refused", name);
  }
});

test("factory: the PM's cadence names each upkeep trigger in order, and the CEO reads the scout note", () => {
  const prompt = (id) => dot("factory").nodes.find((node) => node.id === id).prompt;
  const order = ["cleanup due", "docs due", "ux due", "blitz due", "release due", "scout due", "direction due", "backlog ready"];
  const start = prompt("pm").indexOf("send the first that holds");
  const positions = order.map((event) => prompt("pm").indexOf(event, start));
  assert.ok(start > 0 && positions.every((position) => position > start), `every trigger is named: ${positions}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.match(prompt("ceo"), /docs\/research\/scout-\*\.md/);
  assert.match(dot("release").nodes[0].prompt, /user-facing: yes/);
});

test("feature: the engineer updates affected docs and the reviewer flags stale docs", () => {
  const feature = dot("feature");
  const prompt = (id) => feature.nodes.find((node) => node.id === id).prompt;
  assert.match(prompt("engineer"), /Update the docs the change affects/);
  assert.match(prompt("reviewer"), /user-facing change .* is a medium finding/);
});
