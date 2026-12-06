import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadProjects } from "../lib/config.ts";
import { addTask, createFileBackend, reviewPacket, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { shippedSinceCheckIn } from "../web/server/shipped.ts";
import { taskBoard } from "../web/server/task-board.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

// Accept, then Mark seen, then land: the build had not shipped when the operator looked, so it shows once it lands.
test("a build accepted before Mark seen shows once its commit lands on origin/main", async t => {
  const root = realpathSync(tempDir(t, "shipped-before-land-"));
  const host = join(root, "host");
  const genv = {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (...args) => execFileSync("git", args, { cwd: host, env: genv, encoding: "utf8" }).trim();
  mkdirSync(host);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "seen");
  const seen = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "pending");
  const pending = git("rev-parse", "HEAD");
  // origin/main's tip is cached for 2 s, so each move also advances a mocked clock past that window.
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const setMain = sha => { git("update-ref", "refs/remotes/origin/main", sha); clock += 3000; };
  setMain(seen);

  mkdirSync(join(root, ".config", "temmo"), { recursive: true });
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  writeFileSync(join(root, ".config/temmo/projects.json"), JSON.stringify([{ root: host, project: "demo", url: ntfy.url, peers: "claude" }]));
  const env = { HOME: root, PATH: process.env.PATH, XDG_CONFIG_HOME: join(root, ".config"), XDG_DATA_HOME: join(root, "data"), TEMMO_STATE_DIR: join(root, "state") };

  const accepted = clock - 60_000;
  const doc = { v: 1, tasks: [] };
  for (const [id, commit] of [["seen", seen], ["pending", pending]]) {
    addTask(doc, { id, title: id, status: "done", priority: "P1" }, accepted);
    doc.tasks.at(-1).review = { ...reviewPacket({
      commit, base, branch: `builder/${id}`, submission: id, criteria: "ships",
      check: { code: 0, text: "ok" }, numstat: "1\t0\tlib/x.ts", at: accepted,
    }), decision: { action: "accept", at: accepted, by: "operator:tester" } };
  }
  const file = taskStoreFile("demo", env);
  writeStore(file, doc);
  const ids = list => list.map(item => item.id);
  assert.deepEqual(ids(shippedSinceCheckIn(createFileBackend(file), "demo", host)), ["seen"], "only the landed build shows before the check-in");

  const origin = "https://operator.example";
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, allowedOrigin: origin, landingCheckout: host });
  t.after(() => ui.close());
  const markSeen = () => ui.handle(new Request(origin + "/api/shipped-seen", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo" }),
  }), "shipped-seen");
  assert.equal((await markSeen()).status, 201);

  const backend = createFileBackend(file);
  assert.deepEqual(ids(shippedSinceCheckIn(backend, "demo", host)), [], "Mark seen clears what had shipped");
  setMain(pending);
  assert.deepEqual(ids(shippedSinceCheckIn(backend, "demo", host)), ["pending"], "the build accepted before Mark seen shows once it lands");
  assert.deepEqual(ids(taskBoard(backend, [], [], [], undefined, undefined, { project: "demo", root: host }).shipped), ["pending"]);

  // The next check-in clears it, and the store keeps no commit that has shipped.
  assert.equal((await markSeen()).status, 201);
  assert.deepEqual(ids(shippedSinceCheckIn(backend, "demo", host)), []);
  assert.equal(backend.projectBoard().seen.shipped.pending, undefined);
});
