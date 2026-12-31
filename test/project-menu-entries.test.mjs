import assert from "node:assert/strict";
import { test } from "node:test";
import { projectEntries } from "../web/lib/project-menu.js";

// A project's own menu: what it lists, and which entries need the operator's confirmation or a managed project.

const labels = entries => entries.map(entry => entry.label);

test("a managed project lists every entry, the actions last", () => {
  const entries = projectEntries({ project: "demo", teams: 2, inactive: 0, managed: true });
  assert.deepEqual(labels(entries), ["Project chat", "Teams", "All sessions", "History", "Archive inactive…", "Project info",
    "Request an outcome", "Close project", "Delete project"]);
  assert.equal(entries.find(entry => entry.label === "Delete project").destructive, true);
});

test("an unmanaged project has no project actions", () => {
  assert.deepEqual(labels(projectEntries({ project: "demo", teams: 0, inactive: 0, managed: false })).slice(-1), ["Project info"]);
});

test("Archive inactive is disabled when nothing is inactive", () => {
  const archive = projectEntries({ project: "demo", teams: 0, inactive: 0, managed: false }).find(entry => entry.label === "Archive inactive…");
  assert.equal(archive.disabled, true);
});
