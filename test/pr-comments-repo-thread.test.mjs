// A checkout can hold a fork and its upstream, so a PR number alone does not say where it lives.
// The thread names the PR's repository by its url; the read asks that repository by name and the
// message sent to the agent names it too, and the send carries the thread id.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inboxTopic, loadProjects, sessionLabel } from "../lib/config.ts";
import { landRun } from "../lib/land.ts";
import { parseEnvelope } from "../lib/messaging.ts";
import { commentsMessage, readPrComments } from "../lib/pr-comments.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { fakeGh, reviewThread } from "./helpers/fake-gh.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BASE = "http://127.0.0.1:8795";
const THREAD = "th_00000000000000b1";
const REPO = "upstream/demo";
const PR_URL = `https://github.com/${REPO}/pull/812`;

/** Polls until() returns something or the deadline passes; never a fixed sleep. */
async function until(what, fn) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await fn();
    if (value !== undefined && value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise(done => setTimeout(done, 20));
  }
}

function envOf(home) {
  return { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
}

test("a named repository is read by name, not by the checkout's remotes", async t => {
  const home = tempDir(t, "temmo-pr-comments-repo-");
  const gh = fakeGh(home);
  gh.set({ permissions: { ann: "read" }, threads: [reviewThread([["c1", "ann", "Name this."]])] });
  const { comments } = await readPrComments({ run: landRun, file: join(gh.bin, "gh"), cwd: home, env: envOf(home), number: 812, repo: REPO });
  assert.equal(comments.length, 1);
  const calls = gh.calls();
  const query = calls.find(args => args[1] === "graphql");
  assert.ok(query.includes(`owner=${REPO.split("/")[0]}`), "the graphql query names the owner");
  assert.ok(query.includes(`name=${REPO.split("/")[1]}`), "the graphql query names the repo");
  assert.ok(!query.some(arg => arg.includes("{owner}") || arg.includes("{repo}")), "no placeholder is left to the remotes");
  const permission = calls.find(args => String(args[1]).includes("collaborators"));
  assert.ok(permission && permission[1] === `repos/${REPO}/collaborators/ann/permission`, "the permission check asks the same repository");
});

test("without a named repository the read keeps asking through the checkout", async t => {
  const home = tempDir(t, "temmo-pr-comments-repo-");
  const gh = fakeGh(home);
  gh.set({ threads: [reviewThread([["c1", "ann", "Name this."]])] });
  await readPrComments({ run: landRun, file: join(gh.bin, "gh"), cwd: home, env: envOf(home), number: 812 });
  const query = gh.calls().find(args => args[1] === "graphql");
  assert.ok(query.includes("owner={owner}") && query.includes("name={repo}"));
});

test("the message sent to the agent names the repository the PR is in", () => {
  const comment = { id: "c1", version: "v", author: "ann", write: false, path: "src/a.ts", old: false, outdated: false, reply: false, text: "Name this.", cut: false, url: PR_URL, at: 0 };
  assert.match(commentsMessage(812, [comment], "", REPO), new RegExp(`^A review comment on PR #812 in ${REPO.replace("/", "\\/")}\\.`));
  assert.match(commentsMessage(812, [comment], "", undefined), /^A review comment on PR #812\./);
});

async function setup(t, pr) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-pr-comments-repo-ui-");
  const root = join(home, "demo");
  mkdirSync(root);
  const gh = fakeGh(home);
  const env = { PATH: `${gh.bin}:${process.env.PATH}`, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), TEMMO_STATE_DIR: join(home, "state"), TEMMO_POLL_INTERVAL_MS: "0" };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex" }]));
  const projects = loadProjects(env, { host: "operator" });
  const [cfg] = projects;
  const label = sessionLabel("lead");
  const session = "claude#" + label;
  await recordSession({ ...cfg, peer: "claude", session: label }, { id: "lead", cwd: root, harness: "claude", event: "SessionStart" });
  const list = [{ id: THREAD, project: "demo", title: THREAD, sessions: [session], leadSession: session, status: "active", createdAt: 1, updatedAt: 1, prs: [pr] }];
  const ui = createUi({ projects, env, control: async () => ({ status: "requested" }), hasDraft: async () => false,
    start: async () => ({ status: "starting" }), threadClient: () => ({ list: async () => list, sync: async () => ({}) }) });
  t.after(() => ui.close());
  const get = () => ui.prComments(new Request(`${BASE}/api/pr-comments?project=demo&thread=${THREAD}`));
  // The thread's comments as the browser reads them, after the fake gh answers.
  const listed = async () => {
    const body = await until("the thread's comments", async () => {
      const res = await get();
      return res.status === 200 ? res.json() : undefined;
    });
    return body.prs[0];
  };
  const post = async (comments) => {
    const res = await ui.handle(new Request(`${BASE}/api/pr-comments`, { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" },
      body: JSON.stringify({ project: "demo", thread: THREAD, target: session, number: 812, note: "", comments: comments.map(({ id, version }) => ({ id, version })) }) }), "pr-comments");
    return { status: res.status, ...await res.json() };
  };
  const sentMessages = () => fake.state.publishes.flatMap(item => {
    const message = parseEnvelope(item.message);
    return message?.body?.includes("on PR #812") ? [{ topic: item.topic, to: message.toSession, body: message.body, threadId: message.threadId }] : [];
  });
  return { gh, listed, post, sentMessages, session, label, inbox: inboxTopic("demo", "claude") };
}

test("the sent message names the PR's repository and carries the thread id", async t => {
  const { gh, listed, post, sentMessages, session, label, inbox } = await setup(t, { number: 812, state: "open", url: PR_URL });
  gh.set({ permissions: { ann: "read" }, threads: [reviewThread([["c1", "ann", "Name this."]])] });
  const sent = await post((await listed()).comments);
  assert.deepEqual([sent.status, sent.sent], [200, true]);
  const message = await until("the sent message", async () => sentMessages()[0]);
  assert.deepEqual([message.topic, message.to], [inbox, label]);
  assert.match(message.body, new RegExp(`on PR #812 in ${REPO.replace("/", "\\/")}\\.`), "the message names the repository");
  assert.equal(message.threadId, THREAD, "the send carries the thread id");
  const query = gh.calls().find(args => args[1] === "graphql");
  assert.ok(query.includes("owner=upstream") && query.includes("name=demo"), "the read asked the repository the PR names");
});

test("a PR without a url still reads through the checkout and sends without a repository name", async t => {
  const { gh, listed, post, sentMessages } = await setup(t, { number: 812, state: "open" });
  gh.set({ threads: [reviewThread([["c1", "ann", "Name this."]])] });
  const sent = await post((await listed()).comments);
  assert.equal(sent.sent, true);
  const message = await until("the sent message", async () => sentMessages()[0]);
  assert.match(message.body, /A review comment on PR #812\./);
  assert.ok(!message.body.includes("in upstream/demo"));
  const query = gh.calls().find(args => args[1] === "graphql");
  assert.ok(query.includes("owner={owner}"));
});
