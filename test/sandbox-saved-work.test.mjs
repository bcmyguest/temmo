// A sandboxed session's commits and loose edits are saved on the host at each turn's end, a failed turn included, and a
// new session continues from them in a sandbox of its own when the first one is dead (docs/threads.md "Saved work").
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { boxName, boxOf, boxOwner, newBoxSuffix } from "../lib/session-box.ts";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { savedNote } from "../lib/saved-work.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { parseWireEnvelope } from "../lib/agui.ts";
import { git, idle, lab, until } from "./helpers/sandbox-lab.mjs";

const label = (session) => session.split("#")[1];
const refOf = (session) => `refs/temmo/saved/${label(session)}`;
const child = (prompt, parent, extra = {}) => ({ project: "demo", harness: "claude", prompt, place: "folder", managed: true, parent, spawn: true, system: false, ...extra });
const parentOf = async (runner) => (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
const saved = (cfg, session) => until(() => readOwned(cfg, label(session))?.saved, "the turn's saved work");
const reportFrom = (fake, session, nth = 0) => until(() => fake.state.publishes.map((p) => parseWireEnvelope(p.message)?.body).filter((body) => body?.startsWith(`[spawn_agent] ${session} finished`))[nth], "the child's report");
// Every file of the clone's .git with its bytes: a save must leave all of them as they were.
const gitFiles = (clone) => Object.fromEntries(readdirSync(path.join(clone, ".git"), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [f, readFileSync(f).toString("base64")]));

test("a turn's end saves commits and loose edits on a side ref and leaves branch, index and host files alone", async (t) => {
  const { cfg, root, runner, fake, boxes, env } = await lab(t);
  writeFileSync(path.join(root, ".gitignore"), "secret.env\n");
  git(root, "add", ".gitignore");
  git(root, "commit", "--quiet", "-m", "ignore");
  mkdirSync(path.join(env.XDG_CONFIG_HOME, "git"));
  writeFileSync(path.join(env.XDG_CONFIG_HOME, "git", "ignore"), "# mine\n*.local\n");
  const { session } = await runner.start(child("commit one.txt\nloose two.txt\nloose secret.env\nloose key.local", await parentOf(runner)));
  const report = await reportFrom(fake, session);
  const record = readOwned(cfg, label(session));
  assert.deepEqual({ commits: record.saved.commits, files: record.saved.files, names: record.saved.names }, { commits: 1, files: 1, names: ["two.txt"] });
  assert.equal(git(root, "show", `${refOf(session)}:two.txt`), "two.txt");
  assert.deepEqual(git(root, "ls-tree", "--name-only", refOf(session)).split("\n"), [".gitignore", "one.txt", "two.txt"], "ignored files stay in the sandbox");
  assert.equal(git(record.cwd, "log", "--format=%s", "-1"), "add one.txt", "the branch holds only the agent's commits");
  assert.ok(!existsSync(path.join(record.cwd, "two.txt")), "no loose file reaches the host worktree");
  assert.equal(git(boxes[0].clone, "status", "--porcelain"), "?? key.local\n?? two.txt", "the agent's index is as it left it");
  const read = /git -C (\S+) diff (\S+) (refs\/\S+)\./.exec(report);
  assert.ok(read, `the report says how to read the work: ${report}`);
  assert.match(git(read[1], "diff", "--name-only", read[2], read[3]), /two\.txt/);

  const before = gitFiles(boxes[0].clone);
  const first = record.saved.at;
  await runner.send(session, { text: "nothing new" });
  await until(() => readOwned(cfg, label(session)).saved.at > first, "a second save");
  assert.deepEqual(gitFiles(boxes[0].clone), before, "a save writes nothing in the clone's .git");
  assert.equal(git(root, "rev-parse", refOf(session)), record.saved.sha, "unchanged work keeps its commit");
});

test("a failed turn saves its loose edits, and a new session continues from them after the sandbox died", async (t) => {
  const { cfg, root, runner, fake, boxes, prompts } = await lab(t);
  const parent = await parentOf(runner);
  const { session } = await runner.start(child("Fix the parser\ncommit one.txt\nloose two.txt\nhang", parent));
  await until(() => runner.get(session).status === "running" && existsSync(path.join(boxes[0].clone, "two.txt")), "the turn to run");
  boxes[0].handle.crash("ECONNRESET: the connection closed");
  assert.match(await reportFrom(fake, session), /finished \(error\):\nSaved on the host: 1 commit and 1 uncommitted file \(two\.txt\)[\s\S]*ECONNRESET/);
  rmSync(path.dirname(path.dirname(boxes[0].clone)), { recursive: true, force: true });

  const next = await runner.start(child("Finish it", parent, { continue: session }));
  const record = readOwned(cfg, label(next.session));
  assert.equal(git(record.cwd, "show", "HEAD:two.txt"), "two.txt");
  assert.equal(readFileSync(path.join(boxes[1].clone, "two.txt"), "utf8"), "two.txt\n", "the new sandbox holds the loose edit");
  assert.notEqual(boxes[1].name, boxes[0].name, "it runs in its own sandbox");
  assert.equal(boxes[1].name, boxName("claude", "demo", record.cwd));
  const prompt = await until(() => prompts.find((p) => p.startsWith("Finish it")), "the first prompt");
  assert.match(prompt, new RegExp(`continues the work of ${session}`));
  assert.match(prompt, /Fix the parser/);
  assert.match(prompt, /last report \(error\)[\s\S]*ECONNRESET/);
  assert.equal(git(root, "rev-parse", refOf(session)), readOwned(cfg, label(session)).saved.sha, "the old saved work stays");
  assert.notEqual(readOwned(cfg, label(session)).status, "ended", "the old session stays");
});

test("a save that fails keeps the last good one, and the report says where the rest may be", async (t) => {
  const { cfg, root, runner, fake, boxes } = await lab(t);
  const { session } = await runner.start(child("loose one.txt", await parentOf(runner)));
  const { sha } = await saved(cfg, session);
  await idle(runner, session);
  rmSync(boxes[0].clone, { recursive: true, force: true });
  await runner.send(session, { text: "go on" });
  await until(() => readOwned(cfg, label(session)).saveFailed, "the failed save");
  const report = await reportFrom(fake, session, 1);
  assert.match(report, new RegExp(`was not saved .*only in sandbox ${boxes[0].name}\\. From an earlier turn: Saved on the host`));
  assert.equal(git(root, "rev-parse", refOf(session)), sha);
});

test("continue refuses a session it cannot continue", async (t) => {
  const { runner } = await lab(t);
  const parent = await parentOf(runner);
  await assert.rejects(runner.start(child("x", parent, { continue: "claude#0000000000000000" })), { status: 404 });
  await assert.rejects(runner.start(child("x", parent, { continue: parent })), /ran on this machine/);
  await assert.rejects(runner.start(child("x", parent, { continue: parent, base: "main" })), /takes no base/);
});

test("a box key in the worktree's name picks the sandbox; other worktrees keep the shared one", () => {
  const cwd = `/w/temmo-claude-1${newBoxSuffix()}`;
  assert.match(boxOf(cwd), /^[0-9a-f]{8}$/);
  assert.notEqual(boxName("claude", "demo", cwd), harnessSandboxName("claude", "demo"));
  assert.equal(boxName("claude", "demo", "/w/temmo-claude-1"), harnessSandboxName("claude", "demo"));
  assert.notEqual(boxOwner("claude", "demo", cwd), boxOwner("claude", "demo", "/w/temmo-claude-1"));
});

test("a report with nothing to save carries no note", () => {
  assert.equal(savedNote({ address: "claude#1", root: "/r", sandbox: "s", saved: { ref: "r", sha: "a", base: "a", commits: 0, files: 0, names: [], at: 1 } }), "");
});
