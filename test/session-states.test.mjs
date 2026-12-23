// One state per session on every screen (docs/phone-ui.md "Session states"): the rule, the facts the server sends for it, and what each screen draws.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadConfig, loadProjects, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { addTask, askTask, ownTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { DEAD_MS, STATES, STATE_LABELS, isWorking, quietCounts, sessionCounts, sessionState, stillWorking, workingCount } from "../web/lib/session-state.js";
import { projectRows, projectSummary } from "../web/lib/project-rows.js";
import { INACTIVE_MS, inactiveThreads } from "../web/lib/thread-groups.ts";
import { pageSessions } from "../web/server/session-pages.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";

const WEB = fileURLToPath(new URL("../web", import.meta.url));
const SUFFIXES = ["", ".js", ".jsx", ".ts", ".tsx"];
const NOW = 1_800_000_000_000;
const online = (id, extra) => ({ id, online: true, harness: "claude", project: "demo", subagents: [], pending: [], ...extra });
const crashed = (id, extra) => online(id, { online: false, offlineReason: "exit code 1", lastActivityAt: NOW - 3_600_000, ...extra });
const loaded = new Map();
await swc.loadBindings();

/** Loads a web module as CommonJS, resolving "@/" and relative imports the way the UI build does. */
function load(file) {
  if (loaded.has(file)) return loaded.get(file);
  const exports = {};
  loaded.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: !file.endsWith(".ts") }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const packages = createRequire(file);
  const resolve = id => {
    if (!id.startsWith("@/") && !id.startsWith(".")) return packages(id);
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : path.join(path.dirname(file), id);
    return load(SUFFIXES.map(suffix => base + suffix).find(name => existsSync(name) && statSync(name).isFile()));
  };
  new Function("require", "exports", "module", code)(resolve, exports, { exports });
  return exports;
}

const { SessionList } = load(path.join(WEB, "app/home.jsx"));
const { Dot } = load(path.join(WEB, "app/chat-shared.jsx"));
const { SessionTree } = load(path.join(WEB, "app/thread-sessions.tsx"));
const { ThreadItem } = load(path.join(WEB, "app/thread-sidebar.tsx"));
const { TaskBoard } = load(path.join(WEB, "app/tasks.jsx"));
const html = (component, props) => renderToStaticMarkup(createElement(component, props));
const list = (sessions, props) => html(SessionList, { sessions, now: NOW, open() {}, openAddress() {}, ...props });
const tree = sessions => html(SessionTree, { sessions, all: sessions, label: "Sessions", selected: { level: "home" }, now: NOW, open() {} });

test("a turn the runner says is running stays Working however long it is silent", () => {
  const silent = online("claude#1", { runnerStatus: "running", lastActivityAt: NOW - 30 * 60_000 });
  assert.equal(sessionState(silent, NOW), "working");
  assert.equal(sessionState({ ...silent, runnerStatus: "idle" }, NOW), "idle");
  assert.equal(sessionState({ ...silent, online: false }, NOW), "offline", "a record left behind by a dead process runs nothing");
});

test("a question that holds nothing waits on the operator while the turn goes on, and counts as working", () => {
  const asking = online("claude#1", { pending: [{ kind: "Question", blocking: false }], lastActivityAt: NOW - 1000 });
  assert.equal(sessionState(asking, NOW), "waiting");
  assert.equal(stillWorking(asking, NOW), true);
  assert.equal(isWorking(asking, NOW), true);
  const held = { ...asking, pending: [{ kind: "Approval", blocking: true }] };
  assert.equal(stillWorking(held, NOW), false);
  assert.equal(sessionCounts([asking, held], NOW).running, 1);
});

test("Home shows a failure for a day with its reason, then counts it in the inactive fold", () => {
  const recent = list([crashed("claude#1", { name: "Broken" })], { compact: true });
  assert.match(recent, /data-group="failed"/);
  assert.match(recent, /exit code 1/, "the compact card says why");
  const old = list([crashed("claude#1", { lastActivityAt: NOW - DEAD_MS - 1 }), online("claude#2")]);
  assert.doesNotMatch(old, /data-group="failed"/);
  assert.match(old, /Show 2 inactive · 1 failed/);
  assert.match(list([crashed("claude#1", { lastActivityAt: NOW - DEAD_MS - 1 })], { inactiveOpen: true }), /data-session="claude#1"/, "the fold still holds it");
});

test("a failed session with an open question says the agent has stopped", () => {
  const asked = crashed("claude#1", { pending: [{ kind: "Question", blocking: true, key: "q" }] });
  assert.match(list([asked]), /data-stopped/);
  assert.doesNotMatch(list([crashed("claude#1")]), /data-stopped/);
});

test("every state has its own name for a screen reader beside a dot", () => {
  const dots = STATES.map(state => html(Dot, { state }));
  assert.equal(new Set(dots).size, STATES.length);
  STATES.forEach((state, i) => assert.ok(dots[i].includes(STATE_LABELS[state])));
  assert.deepEqual(STATES.filter((state, i) => /bg-live/.test(dots[i])), ["working"], "only working is live");
  assert.deepEqual(STATES.filter((state, i) => /bg-primary/.test(dots[i])), ["waiting"], "only waiting is primary");
});

test("the task board draws the state its caller gives for each owner", () => {
  const states = { "claude#1": "failed", "claude#2": "working" };
  const tasks = Object.keys(states).map((owner, i) => ({ id: "t" + i, title: "Task " + i, status: "building", blockers: [], owner, ownerOnline: true }));
  const board = html(TaskBoard, { project: "demo", board: { tasks }, now: NOW, open() {}, compose() {}, inspect() {}, move() {},
    ownerDot: address => createElement(Dot, { state: states[address] }) });
  assert.deepEqual([...board.matchAll(/data-dot="(\w+)"/g)].map(match => match[1]).sort(), ["failed", "working"]);
});

test("the thread tree names a hold as a hold and draws an idle session as idle", () => {
  const held = tree([online("claude#1", { afkHold: true })]);
  assert.ok(held.includes(STATE_LABELS.afk));
  assert.doesNotMatch(held, /text-primary|bg-primary/);
  assert.doesNotMatch(tree([online("claude#1")]), /bg-live/);
  assert.match(tree([crashed("claude#1")]), /Failed/);
});

test("the thread tree draws as running exactly the runs the count includes", () => {
  const run = (id, secondsAgo) => ({ id, run: id, kind: "Explore", time: NOW / 1000 - secondsAgo, lastTime: NOW / 1000 - secondsAgo });
  const lead = online("claude#1", { subagents: [run("live", 5), run("quiet", 3600)] });
  const drawn = tree([lead]);
  assert.equal(drawn.split("bg-live").length - 1, workingCount([lead], [lead], NOW), "one live dot for each agent the count includes");
  assert.match(drawn, /data-run="quiet"/, "the quiet run stays listed");
});

test("a thread whose only agent is held names the hold on its own row", () => {
  const row = agent => html(ThreadItem, { row: { id: "th_1", title: "Quiet", shown: "active", status: "active", sessions: [agent.id], agents: [agent], harnesses: ["claude"] },
    all: [agent], selected: { level: "home" }, now: NOW, navigate() {}, project: "demo", rename() {} });
  assert.match(row(online("claude#1", { afkHold: true })), /data-held.*AFK hold/s);
  assert.doesNotMatch(row(online("claude#1")), /data-held/);
});

test("a project row accounts for every session that waits on nobody", () => {
  const agents = [online("a", { runnerStatus: "running" }), online("b"), online("c", { afkHold: true }), crashed("d"), online("e", { online: false }), online("f", { online: false })];
  const [row] = projectRows([{ id: "demo" }], { demo: sessionCounts(agents, NOW) }, { demo: quietCounts(agents, NOW) });
  assert.equal(projectSummary(row), "1 running · 1 idle · 1 on hold · 1 failed · 2 offline");
});

test("Archive inactive skips failed threads, pinned threads and threads with an open question", () => {
  const agents = [
    online("a#1", { online: false }),
    crashed("b#2"),
    crashed("c#3", { gone: true }),
    online("d#4", { online: false, pending: [{ kind: "Question", blocking: true }] }),
    online("e#5", { gone: true, online: false, pending: [{ kind: "Question", blocking: true }] }),
    online("f#6", { online: false }),
  ];
  const thread = (id, session, extra) => ({ id, updatedAt: NOW - INACTIVE_MS - 1, sessions: [session], ...extra });
  const threads = [thread("quiet", "a#1"), thread("pinned", "a#1", { pinned: true }), thread("failed", "b#2"), thread("failed-gone", "c#3"),
    thread("asked", "d#4"), thread("asked-gone", "e#5"), thread("task-asked", "f#6"), thread("task-asked-unknown", "z#9")];
  const tasks = [{ question: { by: "f#6" } }, { owner: "z#9", question: { by: "a#8" } }, { question: { by: "a#1", answer: "yes" } }];
  assert.deepEqual(inactiveThreads(threads, agents, NOW, tasks).map(row => row.id), ["quiet"]);
});

test("the first session page carries a session that waits with no process or prompt of its own", () => {
  const rest = Array.from({ length: 50 }, (_, i) => ({ id: "idle#" + i }));
  const page = pageSessions([...rest, { id: "asks#1", taskQuestion: true }, { id: "runs#2", waiting: true }, { id: "broke#3", offlineReason: "exit code 1" }], NOW, "active");
  assert.deepEqual(page.sessions.map(card => card.id), ["asks#1", "runs#2", "broke#3"]);
});

test("the snapshot sends one set of facts, so a session's card and its sidebar row read the same state", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-states-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = {
    HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "claude", TEMMO_PEERS: "claude",
  };
  const session = (n, status, down) => {
    const id = `55555555-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const label = sessionLabel(id);
    const cfg = { ...loadConfig({ ...env, TEMMO_SESSION: label }), session: label };
    writeState(path.join(cfg.stateDir, cfg.project, "registry", "claude#" + label + ".json"),
      { id: "claude#" + label, sessionId: id, cwd: root, harness: "claude", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid) });
    if (status) writeOwned(cfg, { label, address: "claude#" + label, status, ...(down ? { down: { reason: down, at: Date.now() } } : {}) });
    return "claude#" + label;
  };
  const running = session(1, "running");
  const asker = session(2);
  const owner = session(3);
  const quiet = session(4, "idle");
  // What the runner's stalled-turn watchdog records: the turn still runs and carries a reason.
  const stalled = session(5, "running", "no harness activity for 30 minutes");
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "first", title: "First task", status: "building" }, 1000);
  ownTask(doc, "first", owner, 1000);
  askTask(doc, "first", { text: "Which port?", by: asker, at: 1000 }, 1000);
  writeStore(taskStoreFile("demo", env), doc);
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());
  for (const view of ["sessions", "home"]) {
    const ctrl = new AbortController();
    const state = await firstUpdate(ui.events(new Request(`http://127.0.0.1:8795/api/events?${view === "home" ? "" : "project=demo&"}view=${view}`, { signal: ctrl.signal })), "state");
    ctrl.abort();
    const now = Date.now() + 5 * 60_000;
    const shown = rows => Object.fromEntries(rows.map(row => [row.id, sessionState(row, now)]));
    const expected = { [running]: "working", [asker]: "waiting", [owner]: "waiting", [quiet]: "idle", [stalled]: "failed" };
    assert.deepEqual(shown(state.sessions), expected, view + " cards");
    if (view === "sessions") assert.deepEqual(shown(state.agents), expected, "sidebar rows");
    assert.deepEqual(state.projectCounts.demo, { running: 1, inactive: 1 });
    assert.deepEqual(state.projectQuiet.demo, { failed: 1 });
  }
});
