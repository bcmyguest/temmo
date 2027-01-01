// Message search (docs/phone-ui.md "Search messages"): the index beside the UI's event history, and the two actions that read it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { activityTopic, broadcastTopic, inboxTopic, loadConfig, threadTopic } from "../lib/config.ts";
import { historyFile, openHistory } from "../web/server/history.ts";
import { createSearch, ftsQuery } from "../web/server/search.ts";
import { parseSelection, selectionHash } from "../web/lib/selection.js";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8797";
const SESSION = "bob#0123456789abcdef";
const THREAD = "th_00000000000000a1";
const NOW = 1_800_000_000;
const SEED = "hunter2-hunter2-hunter2";

const msg = (from, to, body, extra = {}) => {
  const [peer, session] = from.split("#");
  const [name, toSession] = to.split("#");
  return JSON.stringify({ v: 1, kind: "msg", from: peer, ...(session ? { session } : {}), to: name, ...(toSession ? { toSession } : {}), body, ...extra });
};
const row = (type, fields, extra = {}) => JSON.stringify({ v: 1, kind: "activity", from: "bob", session: SESSION.split("#")[1], type, ...fields, ...extra });
const textOf = hit => hit.parts.map(part => part.text).join("");
const marked = hit => hit.parts.filter(part => part.hit).map(part => part.text);

/** A history store with a search over it; put() adds one event a second later than the last. */
function store(t, seeds = [SEED]) {
  const searches = [];
  // Hooks run in the order they are set, so this one closes the files before tempDir removes their folder.
  t.after(async () => { await Promise.all(searches.map(search => search.close())); history.close(); });
  const cfg = { stateDir: tempDir(t, "temmo-search-"), url: "http://bus", token: "t" };
  const history = openHistory(cfg);
  const file = historyFile(cfg).replace(/\.sqlite$/, ".search.sqlite");
  let count = 0;
  const open = (now = seeds) => {
    const search = createSearch(cfg, now);
    searches.push(search);
    return { find: async (query, projects = ["demo"]) => (await search.search(query, projects)).hits, search };
  };
  const put = (topic, message) => {
    const id = "e" + ++count;
    history.add(topic, [{ id, time: NOW + count, topic, message }]);
    return id;
  };
  return { cfg, file, open, put, history };
}

test("a quoted phrase matches its words in order, and a bare word matches as a prefix", async t => {
  const { open, put } = store(t);
  const { find } = open();
  const phrase = put(broadcastTopic("demo"), msg("operator", "all", "Merge the release branch today"));
  const apart = put(broadcastTopic("demo"), msg(SESSION, "all", "The branch is cut, so release it"));
  assert.deepEqual((await find('"release branch"')).map(hit => hit.id), [phrase]);
  assert.deepEqual((await find("release branch")).map(hit => hit.id), [apart, phrase], "bare words match in any order, newest first");
  const [first] = await find("rele");
  assert.deepEqual([first.id, first.sender, first.session, first.time, marked(first)], [apart, SESSION, SESSION, NOW + 2, ["release"]]);
  assert.deepEqual(await find('"rele"'), [], "a quoted word matches whole");
  assert.deepEqual(await find('  "" -- '), [], "no word, no hits");
  assert.equal((await find('release" OR (NEAR')).length, 0, "index operators are plain words");
});

test("operator and agent messages are found; machine traffic and repeats are not", async t => {
  const { open, put } = store(t);
  const { find } = open();
  const inbox = inboxTopic("demo", "bob");
  const activity = activityTopic("demo");
  const sent = put(inbox, msg("operator", SESSION, "needle sent", { operatorThread: true }));
  put(activity, row("prompt", { input: "needle sent" }));
  const typed = put(activity, row("prompt", { input: "needle typed" }));
  const said = put(activity, row("text", { output: "needle said" }));
  const question = put(broadcastTopic("demo"), `Question from ${SESSION}\n\nneedle asked?\n\nReply in this topic: reply 1a2b3c4d5e6f YOUR ANSWER`);
  const answer = put(broadcastTopic("demo"), "reply 1a2b3c4d5e6f needle answered");
  const post = put(threadTopic("demo", THREAD), msg("operator", "thread:" + THREAD, "needle posted", { threadId: THREAD }));
  put(inbox, msg("operator", SESSION, "needle posted", { channel: post, threadId: THREAD, operatorThread: true }));
  const copied = "4242";
  put(inbox, msg("operator", SESSION, "needle copied", { channel: copied, threadId: THREAD, operatorThread: true }));
  put(activity, row("prompt", { input: "<task-notification>needle machine" }));
  put(activity, row("tool_result", { tool: "Bash", output: "needle tool" }));
  put(activity, row("text", { output: "needle subagent" }, { agent: { id: "run1", type: "Explore" } }));
  put(inbox, msg("operator", SESSION, "needle system", { system: true }));
  const hits = await find("needle");
  assert.deepEqual(hits.map(hit => hit.id), [copied, post, answer, question, said, typed, sent]);
  assert.deepEqual(hits.map(hit => hit.thread || hit.session), [THREAD, THREAD, SESSION, SESSION, SESSION, SESSION, SESSION]);
  assert.deepEqual(hits.map(hit => hit.sender), ["operator", "operator", "operator", SESSION, SESSION, "operator", "operator"]);
});

test("secrets are masked in snippets and cannot be searched for", async t => {
  const { open, put } = store(t);
  const first = open();
  put(activityTopic("demo"), row("text", { output: `needle ${SEED} token=abcdef123456 https://me:pw@host/x Bearer zyxwvut98765` }));
  const [hit] = await first.find("needle");
  assert.equal(textOf(hit), "needle [redacted] token=*** https://[redacted]@host/x Bearer ***");
  for (const secret of ["hunter2", "abcdef123456", "zyxwvut98765", "pw"]) assert.deepEqual(await first.find(secret), []);
  await first.search.close();
  // A secret learned later is masked in what was indexed before it.
  put(activityTopic("demo"), row("text", { output: "later-secret-value needle" }));
  assert.equal((await open().find("later")).length, 1);
  assert.deepEqual(await open([SEED, "later-secret-value"]).find("later"), []);
});

test("a credential no seed names is masked by its shape, and plain words around one stay", async t => {
  const { open, put } = store(t);
  const cases = {
    "api_key: abcd1234efgh": "api_key: ***",
    "Authorization: Basic dXNlcjpwYXNz": "Authorization: Basic ***",
    "run --token abcd1234efgh now": "run --token *** now",
    '{"token":"abcdefghijkl","n":1}': '{"token":"***","n":1}',
    "push with ghp_abcdefghijklmnopqrstuvwxyz0123456789": "push with ***",
    [["push with npm", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_")]: "push with [redacted]",
    "the token: a basic idea, --token names a flag": "the token: a basic idea, --token names a flag",
  };
  const ids = Object.fromEntries(Object.keys(cases).map(text => [put(activityTopic("demo"), row("text", { output: "needle " + text })), text]));
  const hits = await open().find("needle");
  assert.deepEqual(Object.fromEntries(hits.map(hit => [ids[hit.id], textOf(hit)])), Object.fromEntries(Object.entries(cases).map(([text, shown]) => [text, "needle " + shown])));
});

test("a query keeps its first 12 words, and a control character only separates them", async t => {
  const { open, put } = store(t);
  put(broadcastTopic("demo"), msg("operator", "all", "release branch"));
  assert.equal(ftsQuery("a b c d e f g h i j k l m n").split(" ").length, 12);
  assert.equal(ftsQuery('one "a b c d e f g h i j k l m n" two'), '"one"* "a b c d e f g h i j k"');
  assert.equal(ftsQuery("the the the"), '"the"*');
  assert.equal((await open().find("rele\0 bran")).length, 1);
});

test("a search replaced before its turn is not run", async t => {
  const { open, put } = store(t);
  put(broadcastTopic("demo"), msg("operator", "all", "needle"));
  const { search } = open();
  const replaced = new AbortController();
  const answers = [search.search("needle", ["demo"]), search.search("needle", ["demo"], replaced.signal), search.search("needle", ["demo"])];
  replaced.abort();
  assert.deepEqual((await Promise.all(answers)).map(answer => answer.hits.length), [1, 0, 1]);
});

test("a locked index is kept and used once the lock is gone", async t => {
  const { file, open, put } = store(t);
  put(broadcastTopic("demo"), msg("operator", "all", "needle"));
  const first = open();
  assert.equal((await first.find("needle")).length, 1);
  await first.search.close();
  const other = new DatabaseSync(file);
  other.exec("BEGIN IMMEDIATE");
  const { ino } = statSync(file);
  // A new secret has to rewrite the index, which the other server's lock forbids.
  const second = open([SEED, "another-secret"]);
  await assert.rejects(second.find("needle"), /locked/);
  assert.equal(statSync(file).ino, ino, "the index was not deleted");
  other.exec("ROLLBACK");
  other.close();
  let hits = [];
  for (const until = Date.now() + 20_000; !hits.length && Date.now() < until; await delay(100)) hits = await second.find("needle").catch(() => []);
  assert.equal(hits.length, 1);
  assert.equal(statSync(file).ino, ino);
});

test("a history locked at the start is indexed once the lock is gone, with no search asked", async t => {
  const { cfg, file, open, put, history } = store(t);
  put(broadcastTopic("demo"), msg("operator", "all", "needle")); history.close(); history.close = () => {}; // store() closes it again at the end
  const writer = new DatabaseSync(historyFile(cfg));
  writer.exec("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE"); // In write-ahead mode a writer cannot lock readers out.
  const lines = t.mock.method(process.stderr, "write", () => true).mock;
  open().search.start();
  const logged = () => lines.calls.map(call => String(call.arguments[0])).join("");
  for (const until = Date.now() + 30_000; !logged().includes("next try") && Date.now() < until; await delay(100));
  writer.exec("COMMIT");
  writer.close();
  const indexed = () => {
    if (!existsSync(file)) return 0;
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare("SELECT count(*) AS n FROM messages").get().n; } catch { return 0; } finally { db.close(); }
  };
  for (const until = Date.now() + 30_000; !indexed() && Date.now() < until; await delay(100));
  const text = logged();
  lines.restore();
  assert.equal(indexed(), 1);
  assert.match(text, /search index [0-9a-f]{64}\.search\.sqlite: database is locked; next try in 2 s/);
  assert.doesNotMatch(text, /worker died/);
});

test("the retry line names files without their folder", async t => {
  const { cfg, file, open } = store(t);
  // A folder in the index's place makes opening it fail with a message that holds the whole path.
  mkdirSync(file);
  const lines = t.mock.method(process.stderr, "write", () => true).mock;
  open().search.start();
  const logged = () => lines.calls.map(call => String(call.arguments[0])).join("");
  for (const until = Date.now() + 20_000; !logged().includes("next try") && Date.now() < until; await delay(50));
  const text = logged();
  lines.restore();
  assert.match(text, /search index [0-9a-f]{64}\.search\.sqlite: EISDIR.*next try in 2 s/);
  assert.ok(!text.includes(cfg.stateDir), text);
});

test("a dead search worker is logged once, and the next search starts another", async t => {
  const { open, put } = store(t);
  put(broadcastTopic("demo"), msg("operator", "all", "needle"));
  const { find } = open();
  const lines = t.mock.method(process.stderr, "write", () => true).mock;
  // A crash fires "error", then "exit".
  let exited;
  const post = t.mock.method(Worker.prototype, "postMessage", function () {
    exited = new Promise(resolve => this.once("exit", resolve));
    this.emit("error", new Error("boom"));
    void this.terminate();
  });
  await assert.rejects(find("needle"), /boom/);
  await exited;
  post.mock.restore();
  const logged = lines.calls.map(call => String(call.arguments[0])).filter(line => line.includes("search worker died"));
  lines.restore();
  assert.deepEqual(logged, ["temmo-ui: search worker died: boom; the next search starts it again\n"]);
  assert.equal((await find("needle")).length, 1);
});

test("a full disk leaves what is indexed searchable, is tried less and less often, and heals", async t => {
  const { file, open, put } = store(t);
  put(broadcastTopic("demo"), msg("operator", "all", "needle one"));
  const { search } = open();
  assert.equal((await search.search("needle", ["demo"])).hits.length, 1);
  const disk = new DatabaseSync(file);
  disk.exec("CREATE TRIGGER full BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  const lines = t.mock.method(process.stderr, "write", () => true).mock;
  put(broadcastTopic("demo"), msg("operator", "all", "needle two"));
  for (const until = Date.now() + 5000; Date.now() < until; await delay(250)) {
    const { hits, pending } = await search.search("needle", ["demo"]);
    assert.deepEqual([hits.length, pending], [1, 1]);
  }
  const logged = lines.calls.filter(call => String(call.arguments[0]).includes("disk is full")).length;
  lines.restore();
  assert.ok(logged >= 1 && logged <= 2, `${logged} log lines in 5 s`);
  disk.exec("DROP TRIGGER full");
  disk.close();
  let hits = [];
  for (const until = Date.now() + 20_000; hits.length < 2 && Date.now() < until; await delay(100)) ({ hits } = await search.search("needle", ["demo"]));
  assert.equal(hits.length, 2);
});

test("the index follows new messages, and a deleted or damaged one is rebuilt", async t => {
  const { file, open, put } = store(t);
  const first = open();
  put(broadcastTopic("demo"), msg("operator", "all", "needle one"));
  assert.equal((await first.find("needle")).length, 1);
  put(broadcastTopic("demo"), msg("operator", "all", "needle two"));
  assert.equal((await first.find("needle")).length, 2);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await first.search.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  const second = open();
  assert.equal((await second.find("needle")).length, 2);
  await second.search.close();
  for (const suffix of ["-wal", "-shm"]) rmSync(file + suffix, { force: true });
  writeFileSync(file, "not a database");
  assert.equal((await open().find("needle")).length, 2);
});

test("an index ahead of its history, as after an older copy is restored in place, is rebuilt", async t => {
  const { cfg, open, put } = store(t);
  for (let at = 0; at < 5; at++) put(broadcastTopic("demo"), msg("operator", "all", "needle " + at));
  const first = open();
  assert.equal((await first.find("needle")).length, 5);
  await first.search.close();
  const db = new DatabaseSync(historyFile(cfg));
  db.exec("DELETE FROM events");
  db.close();
  put(broadcastTopic("demo"), msg("operator", "all", "needle restored"));
  assert.deepEqual((await open().find("needle")).map(textOf), ["needle restored"]);
});

test("a query is answered while the index is still being built, and says so", async t => {
  const { open, history } = store(t);
  const topic = broadcastTopic("demo");
  history.add(topic, Array.from({ length: 20_000 }, (_, at) => ({ id: "b" + at, time: NOW + at, topic, message: msg("operator", "all", "needle " + at) })));
  const { search } = open();
  const began = Date.now();
  let answer = await search.search("needle", ["demo"]);
  assert.ok(answer.pending > 0, "the first answer names what is missing");
  for (const until = Date.now() + 30_000; answer.pending && Date.now() < until; await delay(500)) answer = await search.search("needle", ["demo"]);
  assert.equal(answer.pending, 0);
  // The history's writer needs the disk and the lock between reads: 100 batches of 200 leave it at least 3 s.
  assert.ok(Date.now() - began > 3000, "the build pauses between batches");
  assert.equal(answer.hits[0].id, "b19999");
  assert.equal(answer.hits.length, 50);
  assert.equal(answer.more, true);
});

test("search spans projects, ended sessions, cleared chats and unopened threads; around opens one hit", async t => {
  const fake = await startFakeNtfy();
  let ui;
  t.after(async () => { await ui?.close(); await fake.close(); });
  const xdg = tempDir(t, "temmo-xdg-");
  const env = { ...peerEnv(fake, { peer: "operator" }), XDG_CONFIG_HOME: xdg };
  const cfg = loadConfig(env);
  const other = { ...cfg, project: "other" };
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([cfg, other].map(item => ({ project: item.project, root: tempDir(t, "temmo-root-") }))));
  // The session has no registry record: it ended long ago, and its thread is archived.
  const threads = [{ id: THREAD, project: "demo", title: "Old work", status: "archived", sessions: [SESSION], updatedAt: 1 }];
  const threadClient = item => ({ list: async () => item.project === "demo" ? threads : [], sync: async () => ({}), get: async () => threads[0] });
  fake.inject(inboxTopic("demo", "bob"), msg("operator", SESSION, "needle direct", { operatorThread: true }));
  fake.inject(threadTopic("demo", THREAD), msg(SESSION, "thread:" + THREAD, "needle in a thread nobody opened", { threadId: THREAD }));
  fake.inject(broadcastTopic("other"), msg("operator", "all", "needle elsewhere"));
  for (let at = 0; at < 60; at++) fake.inject(broadcastTopic("other"), msg("operator", "all", "filler " + at));
  ui = createUi({ projects: [cfg, other], env, threadClient });
  const post = async (action, body, headers = {}) => {
    const reply = await ui.handle(new Request(`${base}/api/${action}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), action);
    return { ...await reply.json(), status: reply.status };
  };
  assert.equal((await post("clear-history", { project: "demo", session: SESSION })).status, 200);

  let hits = [];
  for (const until = Date.now() + 20_000; hits.length < 3 && Date.now() < until; await delay(100)) ({ hits } = await post("search", { query: "needle" }));
  const byText = Object.fromEntries(hits.map(hit => [textOf(hit), hit]));
  assert.deepEqual(byText["needle direct"].thread, { id: THREAD, title: "Old work" });
  assert.deepEqual(byText["needle in a thread nobody opened"].thread, { id: THREAD, title: "Old work" });
  assert.deepEqual([byText["needle elsewhere"].project, byText["needle elsewhere"].thread], ["other", null]);

  const opened = await post("around", { project: "demo", thread: THREAD, at: byText["needle direct"].id });
  assert.deepEqual(opened.messages.map(item => item.body), ["needle direct", "needle in a thread nobody opened"]);
  const page = await post("around", { project: "other", at: byText["needle elsewhere"].id });
  assert.equal(page.messages.length, 41, "the project chat opens at the message, with those after it");
  assert.equal(page.messages[0].body, "needle elsewhere");

  assert.equal((await post("around", { project: "demo", at: "nope" })).status, 404);
  assert.equal((await post("around", { project: "demo", at: "../x" })).status, 400);
  assert.equal((await post("search", { query: 7 })).status, 400);
  assert.equal((await post("search", { query: "needle" }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post("close", { project: "other" })).status, 200);
  assert.deepEqual((await post("search", { query: "elsewhere" })).hits, [], "a closed project's messages stay out");
  assert.equal((await post("around", { project: "other", at: byText["needle elsewhere"].id })).status, 404);
  assert.ok(existsSync(historyFile(cfg)));
});

test("a search answers at once while the bus hangs", async t => {
  const bus = createServer(() => {}).listen(0, "127.0.0.1");
  await new Promise(done => bus.once("listening", done));
  let ui;
  t.after(async () => { await ui?.close(); bus.closeAllConnections(); bus.close(); });
  const env = { ...peerEnv({ url: `http://127.0.0.1:${bus.address().port}` }, { peer: "operator" }), XDG_CONFIG_HOME: tempDir(t, "temmo-xdg-") };
  const cfg = loadConfig(env);
  const history = openHistory(cfg);
  const topic = threadTopic("demo", THREAD);
  history.add(topic, [{ id: "p1", time: NOW, topic, message: msg(SESSION, "thread:" + THREAD, "needle", { threadId: THREAD }) }]);
  history.close();
  const threads = Array.from({ length: 4 }, (_, at) => ({ id: "th_00000000000000a" + (at + 1), project: "demo", title: "Work", status: "active", sessions: [], updatedAt: 1 }));
  ui = createUi({ projects: [cfg], env, threadClient: () => ({ list: async () => threads, sync: async () => ({}), get: async () => threads[0] }) });
  const ask = async () => {
    const reply = await ui.handle(new Request(base + "/api/search", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ query: "needle" }) }), "search");
    return (await reply.json()).hits;
  };
  // Past 5 s a search fetches the threads' posts again, and by then the thread list has loaded: the hit carries its title.
  let hits = [];
  let slowest = 0;
  for (const until = Date.now() + 7000; Date.now() < until; await delay(200)) {
    const asked = Date.now();
    hits = await ask();
    slowest = Math.max(slowest, Date.now() - asked);
  }
  assert.equal(hits[0].thread.title, "Work");
  assert.ok(slowest < 2000, `the slowest answer took ${slowest} ms`);
});

test("a failure while fetching thread posts is logged and leaves search working", async t => {
  const bus = await startFakeNtfy();
  let ui;
  t.after(async () => { await ui?.close(); await bus.close(); });
  const env = { ...peerEnv(bus, { peer: "operator" }), XDG_CONFIG_HOME: tempDir(t, "temmo-xdg-") };
  // A thread without a usable id makes naming its topic throw.
  const threads = [{ id: 7, project: "demo", title: "Work", status: "active", sessions: [], updatedAt: 1, lastPostAt: 1 }];
  ui = createUi({ projects: [loadConfig(env)], env, threadClient: () => ({ list: async () => threads, sync: async () => ({}), get: async () => threads[0] }) });
  const lines = t.mock.method(process.stderr, "write", () => true).mock;
  const failed = () => lines.calls.some(call => String(call.arguments[0]).includes("fetching thread posts for search failed"));
  let status = 0;
  for (const until = Date.now() + 20_000; !failed() && Date.now() < until; await delay(200)) {
    const reply = await ui.handle(new Request(base + "/api/search", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ query: "needle" }) }), "search");
    status = reply.status;
  }
  const logged = failed();
  lines.restore();
  assert.ok(logged);
  assert.equal(status, 200);
});

test("the hash carries the message a result opens, at the levels that show a chat", () => {
  for (const next of [{ project: "demo", level: "thread", thread: THREAD }, { project: "demo", level: "session", harness: "bob", session: SESSION }, { project: "demo", level: "project" }]) {
    const parsed = parseSelection(selectionHash({ ...next, at: "4aZ-_9" }));
    assert.equal(parsed.at, "4aZ-_9");
    assert.equal(parsed.level, next.level);
    assert.equal(parseSelection(selectionHash({ ...parsed, at: "" })).at, undefined, "Show latest drops it");
  }
  assert.equal(parseSelection("project=demo&level=tasks&at=4aZ").at, undefined);
  assert.equal(parseSelection("project=demo&level=project&at=%22%5D").at, undefined, "a value that is no message id is dropped");
});
