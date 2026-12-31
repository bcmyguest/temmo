import assert from "node:assert/strict";
import { test } from "node:test";
import { taskThreadTitle, threadGroups } from "../web/lib/thread-groups.ts";

const NOW = 1_800_000_000_000;
const tasks = [{ id: "home-a-card-of-what-changed", title: "Home: a card of what changed" }];

test("a Task thread title names the task's own title when the task list holds its id", () => {
  assert.equal(taskThreadTitle("Task home-a-card-of-what-changed", tasks), "Home: a card of what changed");
  assert.equal(taskThreadTitle("Task home-a-card-of-what-changed…", tasks), "Home: a card of what changed");
});

test("a thread title keeps its stored text when no task matches", () => {
  assert.equal(taskThreadTitle("Task home-a-card", tasks), "Task home-a-card");
  assert.equal(taskThreadTitle("Fix the login page", tasks), "Fix the login page");
  assert.equal(taskThreadTitle(undefined, tasks), undefined);
});

test("threadGroups rows carry the resolved title", () => {
  const groups = threadGroups([{ id: "th_1", title: "Task home-a-card-of-what-changed", sessions: [] }], [], NOW, tasks);
  assert.equal(groups.active[0].title, "Home: a card of what changed");
});
