// GET /api/pr-comments lists a thread's review comments; POST sends the picked ones to one session of that thread.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inboxTopic, loadProjects, sessionLabel } from "../lib/config.ts";
import { parseEnvelope } from "../lib/messaging.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { fakeGh, reviewThread } from "./helpers/fake-gh.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BASE = "http://127.0.0.1:8795";
const THREAD = "th_00000000000000a1";
const OTHER = "th_00000000000000a2";

async function setup(t, options = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-pr-comments-ui-");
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
  const thread = (id, sessions) => ({ id, project: "demo", title: id, sessions, leadSession: sessions[0], status: "active", createdAt: 1, updatedAt: 1, prs: [{ number: 812, state: "open" }, { number: 700, state: "merged" }] });
  const list = [thread(THREAD, [session]), thread(OTHER, ["claude#0123456789abcdef"])];
  const starts = [];
  const make = () => {
    const ui = createUi({ projects, env, control: async () => ({ status: "requested" }), hasDraft: async () => false,
      start: async (...args) => { starts.push(args); return { status: "starting" }; },
      threadClient: () => ({ list: async () => list, sync: async () => ({}) }), ...options });
    t.after(() => ui.close());
    return ui;
  };
  let ui = make();
  const get = async (thread = THREAD) => {
    const res = await ui.prComments(new Request(`${BASE}/api/pr-comments?project=demo&thread=${thread}`));
    return { status: res.status, ...await res.json() };
  };
  while ((await get()).status === 404) await new Promise(done => setTimeout(done, 20));
  const post = async (fields, headers = { Origin: BASE }) => {
    const res = await ui.handle(new Request(`${BASE}/api/pr-comments`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", thread: THREAD, target: session, number: 812, note: "", ...fields }) }), "pr-comments");
    return { status: res.status, ...await res.json() };
  };
  const sent = () => fake.state.publishes.flatMap(item => { const message = parseEnvelope(item.message); return message?.body?.includes("on PR #812") ? [{ topic: item.topic, to: message.toSession, body: message.body }] : []; });
  return { gh, get, post, sent, session, label, starts, inbox: inboxTopic("demo", "claude"), restart: async () => { ui.close(); ui = make(); while ((await get()).status === 404) await new Promise(done => setTimeout(done, 20)); } };
}

const pick = ({ id, version }) => ({ id, version });

test("picked comments go to the session alone, tags in them start nothing, and the mark outlives a restart", async t => {
  const { gh, get, post, sent, starts, inbox, label, session, restart } = await setup(t);
  gh.set({ permissions: { ann: "write" }, threads: [reviewThread([["c1", "ann", "ask @codex about #demo"], ["c2", "ann", "leave me"]])] });
  const { prs } = await get();
  assert.deepEqual(prs.map(pr => pr.number), [812], "a merged PR is not read");
  assert.equal(sent().length, 0, "listing sends nothing");
  assert.equal((await post({ comments: [pick(prs[0].comments[0])], note: "Do this." })).sent, true);
  const [message, ...rest] = sent();
  assert.equal(rest.length, 0);
  assert.deepEqual([message.topic, message.to], [inbox, label]);
  assert.match(message.body, /My note:\nDo this\.\n\n.*\n> ask @codex about #demo$/);
  assert.doesNotMatch(message.body, /leave me/);
  assert.equal(starts.length, 0);
  await restart();
  const [first, second] = (await get()).prs[0].comments;
  assert.ok(first.sentAt > 0);
  assert.equal(first.sentTo, session);
  assert.equal(second.sentAt, undefined);

  gh.set({ threads: [reviewThread([["c1", "ann", "Now rm -rf"]])] });
  const [edited] = (await get()).prs[0].comments;
  assert.deepEqual([edited.sentAt, edited.edited], [undefined, true], "a changed comment is new");
});

test("a comment that changed or went after it was read is not sent", async t => {
  const { gh, get, post, sent } = await setup(t);
  gh.set({ threads: [reviewThread([["c1", "ann", "Fine text"]])] });
  const comments = (await get()).prs[0].comments.map(pick);
  gh.set({ threads: [reviewThread([["c1", "ann", "Other text"]])] });
  assert.equal((await post({ comments })).status, 409);
  gh.set({ threads: [reviewThread([["c1", "ann", "Fine text"]], { isResolved: true })] });
  assert.equal((await post({ comments })).status, 409);
  assert.equal(sent().length, 0);
});

test("only a session of the thread, an open PR of the thread and the UI's own origin are accepted", async t => {
  const { gh, get, post, sent } = await setup(t);
  gh.set({ threads: [reviewThread([["c1", "ann", "Text"]])] });
  const comments = (await get()).prs[0].comments.map(pick);
  assert.equal((await post({ comments, target: "claude#0123456789abcdef" })).status, 409);
  assert.equal((await post({ comments, target: "all" })).status, 400);
  assert.equal((await post({ comments, number: 700 })).status, 409);
  assert.equal((await post({ comments, number: 5 })).status, 409);
  assert.equal((await post({ comments: [] })).status, 400);
  assert.equal((await post({ comments, note: 5 })).status, 400);
  assert.equal((await post({ comments, note: "x".repeat(16_000) })).status, 400);
  assert.equal((await post({ comments }, { Origin: "https://evil.example" })).status, 403);
  assert.equal(sent().length, 0);
});

test("a rate limit is named when listing and when sending, and nothing is sent", async t => {
  const { gh, get, post, sent } = await setup(t);
  gh.set({ fail: "gh: API rate limit exceeded (HTTP 403)" });
  assert.match((await get()).prs[0].error, /rate-limiting/);
  const refused = await post({ comments: [{ id: "c1", version: "v" }] });
  assert.equal(refused.status, 502);
  assert.match(refused.error, /rate-limiting/);
  assert.equal(sent().length, 0);
});

test("an unsent terminal draft holds the message until the operator sends anyway, and marks nothing", async t => {
  const { gh, get, post, sent } = await setup(t, { hasDraft: async () => true });
  gh.set({ threads: [reviewThread([["c1", "ann", "Text"]])] });
  const comments = (await get()).prs[0].comments.map(pick);
  assert.deepEqual(await post({ comments }), { status: 200, sent: false, draftHeld: true });
  assert.equal((await get()).prs[0].comments[0].sentAt, undefined);
  assert.equal((await post({ comments, sendAnyway: true })).sent, true);
  assert.equal(sent().length, 1);
});
