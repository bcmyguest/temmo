// POST /api/land reads the operator's Merge answer from the linked task, never from the request body.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadProjects } from "../lib/config.ts";
import { LandRefused, heldAnswer } from "../lib/land.ts";
import { createFileBackend, reviewPacket, taskStoreFile } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const origin = "https://operator.example";
const SHA = "a".repeat(40);
const STALE = "b".repeat(40);
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };

// A UI over one project whose task "t" was reviewed at SHA; land.merge records its options and acts like a high-risk gate.
async function setup(t) {
  const root = realpathSync(tempDir(t, "land-hold-answer-"));
  const host = join(root, "host");
  mkdirSync(host);
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  mkdirSync(join(root, ".config", "temmo"), { recursive: true });
  writeFileSync(join(root, ".config/temmo/projects.json"), JSON.stringify([{ root: host, project: "demo", url: ntfy.url, peers: "claude" }]));
  const env = { HOME: root, PATH: process.env.PATH, XDG_CONFIG_HOME: join(root, ".config"), XDG_DATA_HOME: join(root, "data"), TEMMO_STATE_DIR: join(root, "state") };
  const tasks = createFileBackend(taskStoreFile("demo", env));
  await tasks.add({ id: "t", title: "Gate a high-risk PR" });
  await tasks.submitReview("t", reviewPacket({ branch: "feat/t", commit: SHA, base: "c".repeat(40), check: { code: 0 }, submission: "t", at: 0 }));
  const calls = [];
  const land = {
    list: async () => [],
    merge: async (number, headSha, options = {}) => {
      calls.push({ number, headSha, operatorMerge: Boolean(options.operatorMerge), held: Boolean(options.hold) });
      if (options.operatorMerge) return { merged: true, number };
      await options.hold?.(`Merge #${number}? risk high: touches lib/land.ts`);
      throw new LandRefused(`#${number} is high risk and waits for the operator`);
    },
    startDeploy: async () => {},
    lastDeploy: async () => null,
  };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, allowedOrigin: origin, auth, land });
  t.after(() => ui.close());
  const post = (body) => ui.handle(new Request(origin + "/api/land", {
    method: "POST", headers: { "x-test-login": "alice", origin, "content-type": "application/json" }, body: JSON.stringify(body),
  }), "land");
  return { tasks, calls, post };
}

test("with no answer the first land holds the task and a client answer:'merge' does not skip the gate", async (t) => {
  const { tasks, calls, post } = await setup(t);
  assert.equal((await post({ number: 7, headSha: SHA, answer: "merge" })).status, 409);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: false, held: true });
  const task = tasks.get("t");
  assert.equal(task.status, "blocked");
  assert.equal(task.question.text, "Merge #7? risk high: touches lib/land.ts");
  // Asked and still unanswered: refused again without asking again.
  assert.equal((await post({ number: 7, headSha: SHA, answer: "merge" })).status, 409);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: false, held: false });
});

test("a Hold answer keeps refusing and does not re-ask", async (t) => {
  const { tasks, calls, post } = await setup(t);
  await post({ number: 7, headSha: SHA });
  await tasks.update("t", { answer: { text: "Hold", by: "operator:alice" } });
  assert.equal((await post({ number: 7, headSha: SHA, answer: "merge" })).status, 409);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: false, held: false });
  assert.equal(tasks.get("t").question.answer.text, "Hold");
});

test("a Merge answer to the hold at this head merges it", async (t) => {
  const { tasks, calls, post } = await setup(t);
  await post({ number: 7, headSha: SHA });
  await tasks.update("t", { answer: { text: "Merge", by: "operator:alice" } });
  assert.equal((await post({ number: 7, headSha: SHA })).status, 201);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: true, held: false });
});

test("a Merge answer given for an older head does not merge the new head; it asks again", async (t) => {
  const { tasks, calls, post } = await setup(t);
  // Held and answered Merge at STALE, then the branch moved to SHA and was reviewed there.
  await tasks.update("t", { status: "blocked", ask: { text: "Merge #7? risk high: touches lib/land.ts", by: "land", options: ["Merge", "Hold"] }, progress: { by: "land", text: `merge held #7 at ${STALE}: waits for the operator` } });
  await tasks.update("t", { answer: { text: "Merge", by: "operator:alice" } });
  assert.equal((await post({ number: 7, headSha: SHA })).status, 409);
  assert.deepEqual(calls.at(-1), { number: 7, headSha: SHA, operatorMerge: false, held: true });
  assert.equal(tasks.get("t").question.answer, undefined);
});

test("heldAnswer reads only this PR's land ask held at this head", () => {
  const held = (pr, sha, at = 5) => ({ at, by: "land", text: `merge held #${pr} at ${sha}: waits for the operator` });
  const ask = (answer, text = "Merge #7? risk high: x", by = "land") => ({ text, by, at: 5, options: ["Merge", "Hold"], ...(answer ? { answer: { text: answer, by: "op", at: 6 } } : {}) });
  assert.equal(heldAnswer({ progress: [] }, 7, SHA), null);
  assert.equal(heldAnswer({ progress: [held(7, SHA)], question: ask() }, 7, SHA), "waiting");
  assert.equal(heldAnswer({ progress: [held(7, SHA)], question: ask("Hold") }, 7, SHA), "hold");
  assert.equal(heldAnswer({ progress: [held(7, SHA)], question: ask("Merge") }, 7, SHA), "merge");
  assert.equal(heldAnswer({ progress: [held(7, SHA), held(7, STALE)], question: ask("Merge") }, 7, SHA), null, "the latest hold is for another head");
  assert.equal(heldAnswer({ progress: [held(8, SHA)], question: ask("Merge", "Merge #8? risk high: x") }, 7, SHA), null, "another PR");
  assert.equal(heldAnswer({ progress: [held(7, SHA)], question: ask("Merge", "Merge #7? risk high: x", "pm") }, 7, SHA), null, "an ask not from land");
  assert.equal(heldAnswer({ progress: [held(7, SHA, 4)], question: ask("Merge") }, 7, SHA), null, "an ask newer than the hold");
});
