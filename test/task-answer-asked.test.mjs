// A task answer that names the question it was given to never lands on another one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerTask } from "../lib/tasks.ts";

const doc = () => ({ tasks: [{ id: "m1", title: "Merge", status: "review", progress: [], question: { text: "Merge it?", by: "land", at: 5 } }] });

test("an answer to an older or answered question is refused and changes nothing", () => {
  const store = doc();
  assert.throws(() => answerTask(store, "m1", { text: "Merge", by: "operator", asked: 4 }));
  assert.equal(store.tasks[0].question.answer, undefined);
  answerTask(store, "m1", { text: "Merge", by: "operator", asked: 5 });
  assert.throws(() => answerTask(store, "m1", { text: "Hold", by: "operator", asked: 5 }));
  assert.equal(store.tasks[0].question.answer.text, "Merge");
});

test("a caller that names no question answers the open one, as before", () => {
  const store = doc();
  answerTask(store, "m1", { text: "Merge", by: "operator" });
  assert.equal(store.tasks[0].question.answer.text, "Merge");
});
