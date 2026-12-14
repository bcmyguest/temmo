// Home's bulk-land preview (docs/harness2-v2.md, Home confirm S2a): landPreview names exactly the reviews landReviews would
// take, in the same order, and only the reviews a bulk land takes. A fake task store stands in for the project's tasks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { landPreview, landReviews } from "../web/server/land-reviews.ts";

const green = (id, at, extra = {}) => ({
  id, title: `Title ${id}`, status: "review", blockers: [],
  review: { branch: `builder/${id}`, commit: "e".repeat(40), submission: `s-${id}`, at, check: { code: 0 }, ...(extra.review ?? {}) },
  question: { answer: { by: "operator", text: "merge when green" } },
  ...(extra.task ?? {}),
});

function store(list) {
  const byId = new Map(list.map((task) => [task.id, task]));
  return { list: () => list.map((task) => ({ ...task })), get: (id) => byId.get(id) };
}

test("the preview lists exactly the reviews a bulk land takes, in its order", async () => {
  const tasks = store([
    green("widget-b", 2000),
    green("widget-a", 1000),
    green("pm-merge-1", 3000),
    { ...green("held", 1500), question: { answer: { by: "agent", text: "merge when green" } } },
    { ...green("building", 1600), status: "building" },
    { ...green("decided", 1700), review: { decision: "reject", at: 1700, branch: "builder/decided", commit: "e".repeat(40), submission: "s-decided", check: { code: 0 } } },
  ]);
  const projects = [{ name: "alpha", tasks }];
  const preview = landPreview(projects);
  const taken = [];
  await landReviews(projects, {
    merge: async (review) => { taken.push(review.branch); return { landed: false, opened: true }; },
    by: "operator",
  });
  // pm-merge runs first (its stage ranks ahead), then the rest by review time; held, building and decided are not taken.
  assert.deepEqual(preview.map((row) => row.id), ["pm-merge-1", "widget-a", "widget-b"]);
  assert.deepEqual(preview.map((row) => row.id), taken.map((branch) => branch.replace("builder/", "")));
  assert.deepEqual(preview[0], { project: "alpha", id: preview[0].id, title: `Title ${preview[0].id}` });
});

test("a preview with no authorized review is empty, and names nothing to land", () => {
  const projects = [{ name: "beta", tasks: store([{ id: "x", status: "building", blockers: [] }]) }];
  assert.deepEqual(landPreview(projects), []);
});
