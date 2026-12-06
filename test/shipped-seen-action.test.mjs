import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadProjects } from "../lib/config.ts";
import { addTask, createFileBackend, reviewPacket, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { seenAt } from "../lib/shipped.ts";
import { createUi } from "../web/server/ui.ts";
import { taskBoard } from "../web/server/task-board.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

test("POST shipped-seen stores the check-in and the board drops builds accepted before it", async t => {
  const root = realpathSync(tempDir(t, "shipped-seen-"));
  const host = join(root, "host");
  const genv = {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (...args) => execFileSync("git", args, { cwd: host, env: genv, encoding: "utf8" }).trim();
  mkdirSync(host);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const landed = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", landed);
  mkdirSync(join(root, ".config", "temmo"), { recursive: true });
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  writeFileSync(join(root, ".config/temmo/projects.json"), JSON.stringify([{ root: host, project: "demo", url: ntfy.url, peers: "claude" }]));
  const env = { HOME: root, PATH: process.env.PATH, XDG_CONFIG_HOME: join(root, ".config"), XDG_DATA_HOME: join(root, "data"), TEMMO_STATE_DIR: join(root, "state") };

  // Two accepted builds on origin/main: one accepted before the check-in and one after it.
  const older = Date.now() - 60_000;
  const newer = Date.now() + 60_000;
  const doc = { v: 1, tasks: [] };
  for (const [id, at] of [["older", older], ["newer", newer]]) {
    addTask(doc, { id, title: id, status: "done", priority: "P1" }, older);
    doc.tasks.at(-1).review = { ...reviewPacket({
      commit: landed, base: landed, branch: `builder/${id}`, submission: id, criteria: "ships",
      check: { code: 0, text: "ok" }, numstat: "1\t0\tlib/x.ts", at,
    }), decision: { action: "accept", at, by: "operator:tester" } };
  }
  const file = taskStoreFile("demo", env);
  writeStore(file, doc);
  const backend = createFileBackend(file);
  assert.deepEqual(taskBoard(backend, [], [], [], undefined, undefined, { project: "demo", root: host }).shipped.map(item => item.id), ["newer", "older"]);

  const origin = "https://operator.example";
  const ui = createUi({
    projects: loadProjects(env, { host: "operator" }), env, allowedOrigin: origin, landingCheckout: host,
  });
  t.after(() => ui.close());
  const response = await ui.handle(new Request(origin + "/api/shipped-seen", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo" }),
  }), "shipped-seen");
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, "Marked seen");

  const after = createFileBackend(file);
  const at = seenAt(after.projectBoard());
  assert.ok(at >= Date.now() - 60_000 && at < newer, "the check-in moment is now");
  assert.equal(after.projectBoard().seen.shipped.by, "operator");
  const board = taskBoard(after, [], [], [], undefined, undefined, { project: "demo", root: host });
  assert.deepEqual(board.shipped.map(item => item.id), ["newer"], "the board drops the build accepted before the check-in");
  assert.equal(board.seen, at);
});
