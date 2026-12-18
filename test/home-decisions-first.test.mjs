import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadProjects } from "../lib/config.ts";
import { createFileBackend, reviewPacket, taskStoreFile } from "../lib/tasks.ts";
import { reviewQueue, landReviews } from "../web/server/land-reviews.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const answer = (by = "operator:ann", text = "Merge when green") => ({ by, text });
function reviewed(id, at, { status = "review", answered = answer(), blockers = [] } = {}) {
  return { id, title: "Title " + id, status, blockers, question: answered ? { answer: answered } : {}, review: { branch: "builder/" + id, commit: id, submission: id, check: { code: 0 }, at } };
}
function project(name, tasks) {
  return { name, tasks: { list: () => tasks, get: id => tasks.find(task => task.id === id), decideReview: async () => {} } };
}

test("the bulk land queue names the authorized reviews in the order landing opens them", async () => {
  const projects = [
    project("demo", [reviewed("ordinary", 3), reviewed("answer-sync", 5), reviewed("pm-merge-gate", 9), reviewed("no-answer", 1, { answered: null }),
      reviewed("pm-answer", 2, { answered: answer("pm", "Merge when green") }), reviewed("not-review", 4, { status: "building" })]),
    project("other", [reviewed("quiet", 2)]),
  ];
  const queue = reviewQueue(projects);
  assert.deepEqual(queue, [
    { project: "demo", id: "pm-merge-gate", title: "Title pm-merge-gate" },
    { project: "demo", id: "answer-sync", title: "Title answer-sync" },
    { project: "other", id: "quiet", title: "Title quiet" },
    { project: "demo", id: "ordinary", title: "Title ordinary" },
  ]);
  const opened = [];
  await landReviews(projects, { by: "operator", merge: async review => { opened.push(review.commit); return { landed: false, opened: true, detail: "PR" }; } });
  assert.deepEqual(opened, queue.map(item => item.id), "the confirm names exactly the reviews that run");
});

// The landing checkout registered as names[0]; each other name gets its own checkout, which the UI cannot land from.
// reviews(name) lists [at, id, answered] for that project's reviews; answered ones say "Merge when green".
async function landingFixture(t, names, reviews) {
  const root = realpathSync(tempDir(t, "home-decisions-"));
  const genv = {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const host = join(root, "host");
  mkdirSync(host);
  const git = (...args) => spawnSync("git", args, { cwd: host, env: genv, encoding: "utf8" }).stdout.trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(host, "base.txt"), "base\n");
  git("add", "base.txt");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  mkdirSync(join(root, ".config", "temmo"), { recursive: true });
  const rootOf = name => name === names[0] ? host : join(root, name);
  for (const name of names.slice(1)) mkdirSync(rootOf(name));
  writeFileSync(join(root, ".config/temmo/projects.json"), JSON.stringify(names.map(project => ({ root: rootOf(project), project, url: ntfy.url, peers: "claude" }))));
  const env = { HOME: root, PATH: process.env.PATH, XDG_CONFIG_HOME: join(root, ".config"), XDG_DATA_HOME: join(root, "data"), TEMMO_STATE_DIR: join(root, "state") };
  for (const name of names) {
    const tasks = createFileBackend(taskStoreFile(name, env));
    for (const [at, id, answered] of reviews(name)) {
      git("switch", "-q", "-c", "builder/" + id, "main");
      writeFileSync(join(host, id + ".txt"), id + "\n");
      git("add", id + ".txt");
      git("commit", "-q", "-m", id);
      const tip = git("rev-parse", "HEAD");
      await tasks.add({ id, title: id });
      await tasks.update(id, { ask: { text: "When should this land?", by: "pm" } });
      if (answered) await tasks.update(id, { answer: { text: "Merge when green", by: "operator:tester" } });
      await tasks.submitReview(id, reviewPacket({ branch: "builder/" + id, commit: tip, base, check: { code: 0 }, submission: id, at }));
    }
  }
  git("switch", "-q", "main");
  const opened = [];
  const origin = "https://operator.example";
  const ui = createUi({
    projects: loadProjects(env, { host: "operator" }), env, allowedOrigin: origin, landingCheckout: host,
    runMergeReview(review) { opened.push(review.branch); return { landed: false, opened: true, detail: "PR" }; },
  });
  t.after(() => ui.close());
  // The first snapshot the events stream sends for `query`.
  const snapshot = async (query) => {
    const ctrl = new AbortController();
    const updates = sse(ui.events(new Request(origin + "/api/events?" + query, { signal: ctrl.signal })));
    try {
      return (await updates.next()).value.data;
    } finally {
      await updates.return();
      ctrl.abort();
    }
  };
  const land = (project) => ui.handle(new Request(origin + "/api/land-reviews", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ project }),
  }), "land-reviews");
  return { opened, snapshot, land };
}

test("the Home snapshot lists the landing queue and opens nothing until a land request", async (t) => {
  const { opened, snapshot } = await landingFixture(t, ["demo"], () => [[1, "ordinary", true], [2, "pm-merge-gate", true], [3, "unanswered", false]]);
  assert.deepEqual((await snapshot("view=home")).landQueue, [
    { project: "demo", id: "pm-merge-gate", title: "pm-merge-gate" },
    { project: "demo", id: "ordinary", title: "ordinary" },
  ]);
  assert.deepEqual(opened, [], "viewing the queue lands nothing");
});

// Only the project checked out at the landing checkout can land, so another project's answered review never joins a queue.
test("a project view's landing queue holds only the reviews that view can land", async (t) => {
  const { opened, snapshot, land } = await landingFixture(t, ["demo", "other"], name => [[name === "demo" ? 1 : 2, name + "-review", true]]);
  assert.deepEqual((await snapshot("project=demo")).landQueue, [{ project: "demo", id: "demo-review", title: "demo-review" }]);
  assert.equal((await snapshot("project=other")).landQueue, undefined, "a project the UI cannot land from has no queue");
  assert.deepEqual((await snapshot("view=home")).landQueue, [{ project: "demo", id: "demo-review", title: "demo-review" }]);
  assert.deepEqual(opened, []);
  assert.equal((await land("other")).status, 403, "the project view with no queue lands nothing");
  assert.equal((await land("demo")).status, 202);
  const deadline = Date.now() + 5_000;
  while (!(await snapshot("project=demo")).landing.finished) {
    assert.ok(Date.now() < deadline, "the land run finishes");
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(opened, ["builder/demo-review"], "the project's land run opens exactly the queue its confirm named");
});
