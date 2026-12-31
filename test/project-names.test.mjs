import assert from "node:assert/strict";
import { test } from "node:test";
import { projectName, projectNames, projectSummary } from "../web/lib/project-rows.js";

test("a project reads its folder name, else its id without the generated hash", () => {
  assert.equal(projectName("oncebitten-50b48cc7ea46", "oncebitten"), "oncebitten");
  assert.equal(projectName("oncebitten-50b48cc7ea46"), "oncebitten");
  assert.equal(projectName("my-app"), "my-app");
  assert.equal(projectName("temmo-ui-1234567890ab", "temmo-ui-tools"), "temmo-ui-tools");
});

test("two rows that would read the same get the first six digits of their hash", () => {
  const rows = [{ id: "api-aaaaaaaaaaaa" }, { id: "api-bbbbbbbbbbbb" }, { id: "web" }];
  const names = projectNames(rows);
  assert.equal(names.get("api-aaaaaaaaaaaa"), "api · aaaaaa");
  assert.equal(names.get("api-bbbbbbbbbbbb"), "api · bbbbbb");
  assert.equal(names.get("web"), "web");
});

test("a folder name tells two rows apart without a hash when the ids have none", () => {
  const names = projectNames([{ id: "x" }, { id: "y" }], { x: "shared", y: "shared" });
  assert.equal(names.get("x"), "shared · x");
  assert.equal(names.get("y"), "shared · y");
});

test("the summary names running, failed and idle, never offline", () => {
  assert.equal(projectSummary({ running: 1, inactive: 2, quiet: { failed: 1, offline: 192 } }), "1 running · 1 failed · 2 idle");
  assert.equal(projectSummary({ running: 0, inactive: 0, quiet: { offline: 192 } }), "Nothing running");
  assert.equal(projectSummary({ running: 0, inactive: 0 }), "");
});
