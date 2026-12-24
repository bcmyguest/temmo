// A session is a row in one thread only: a spawned child with a thread of its own shows under its parent as a link there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadProjects, sessionLabel } from "../lib/config.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";
import { markMoved } from "../web/lib/fleet-threads.ts";

const require = createRequire(import.meta.url);
const WEB = new URL("../web/", import.meta.url).pathname;
await swc.loadBindings();
const cache = new Map();
const resolve = (base) => ["", ".tsx", ".ts", ".jsx", ".js"].map(ext => base + ext).find(file => existsSync(file) && !file.endsWith("/"));
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    filename: file, jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const local = (id) => {
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
    const found = base && resolve(base.replace(/\.js$/, ""));
    return found ? load(found) : require(id);
  };
  new Function("require", "exports", "module", code)(local, exports, { exports });
  return exports;
}
const { ThreadSidebar } = load(path.join(WEB, "app/thread-sidebar.tsx"));
const { SessionTree } = load(path.join(WEB, "app/thread-sessions.tsx"));
const { ThreadAgents } = load(path.join(WEB, "app/thread-agents.tsx"));

const NOW = 1_800_000_000_000;
const id = (peer, n) => peer + "#" + String(n).padStart(16, "0");
const session = (address, name, extra) => ({ id: address, peer: address.split("#")[0], name, online: true, lastActivityAt: NOW - 1000, ...extra });
const lead = session(id("claude", 1), "Lead");
const helper = session(id("codex", 2), "Same tree helper", { parent: lead.id });
const child = session(id("opencode", 3), "Own tree child", { parent: lead.id });
const grandchild = session(id("claude", 4), "Moved grandchild", { parent: child.id });
const agents = [lead, helper, child, grandchild];
// As the sync assigns them: a child in another worktree gets a child thread. The operator moved the grandchild to the lead's.
const parentThread = { id: "th_000000000000000a", title: "Main work", sessions: [lead.id, helper.id, grandchild.id], leadSession: lead.id, updatedAt: NOW };
const childThread = { id: "th_000000000000000b", title: "Side work", sessions: [child.id], parentThreadId: parentThread.id, updatedAt: NOW };

const sidebar = (threads, props = {}) => renderToStaticMarkup(createElement(ThreadSidebar, {
  data: { project: "demo", projects: [{ id: "demo" }], agents, threads }, selected: { level: "project", project: "demo" }, now: NOW, navigate() {}, newThread() {}, counts: { waiting: 0, tasks: 0 }, decisions: 0, ...props,
}));
const rows = (html) => [...html.matchAll(/data-session="([^"]+)"/g)].map(match => match[1]).sort();
const links = (html) => [...html.matchAll(/data-session-link="([^"]+)"/g)].map(match => match[1]);
const everyone = agents.map(agent => agent.id).sort();

test("each session is a row in exactly one thread, and its parent's thread links to it", () => {
  const html = sidebar([parentThread, childThread]);
  assert.deepEqual(rows(html), everyone);
  assert.deepEqual(links(html).sort(), [child.id, grandchild.id].sort());
  assert.match(html, /aria-label="Go to Own tree child in thread Side work"/);
});

test("a working child counts in its own thread, not in its parent's", () => {
  const html = sidebar([parentThread, childThread]);
  assert.match(html, /data-thread="th_000000000000000a" data-working="3"/);
  assert.match(html, /data-thread="th_000000000000000b" data-working="1"/);
});

test("a pattern run's member links to a child that has a thread of its own", () => {
  const html = renderToStaticMarkup(createElement(SessionTree, { sessions: [lead], all: agents, homes: new Map([[lead.id, parentThread], [child.id, childThread]]),
    label: "Members", selected: { level: "home" }, now: NOW, open() {} }));
  assert.deepEqual(links(html), [child.id]);
  assert.deepEqual(rows(html), [lead.id, helper.id].sort());
});

test("a child no thread lists yet nests under its parent", () => {
  const html = sidebar([{ ...parentThread, sessions: [lead.id] }]);
  assert.deepEqual(links(html), []);
  assert.ok(html.includes(`data-session="${child.id}"`));
});

test("an ended child in another thread leaves no link", () => {
  const html = renderToStaticMarkup(createElement(SessionTree, { sessions: [lead], all: [lead, { ...child, gone: true }], homes: new Map([[child.id, childThread]]),
    label: "Members", selected: { level: "home" }, now: NOW, open() {} }));
  assert.deepEqual(links(html), []);
  assert.deepEqual(rows(html), [lead.id]);
});

test("a session that changed project is marked where it was, not where it is", () => {
  const card = (seenAt) => ({ id: lead.id, registered: true, seenAt });
  const movedTo = (cards, others) => markMoved(cards, others)[0].movedTo;
  assert.equal(movedTo([card(1)], [{ project: "next", cards: [card(5)] }, { project: "middle", cards: [card(3)] }]), "next");
  assert.equal(movedTo([card(5)], [{ project: "old", cards: [card(1)] }]), undefined);
  assert.equal(movedTo([card(1)], [{ project: "next", cards: [{ id: lead.id, seenAt: 5 }] }]), undefined, "a message seen in another project is no record there");
  const moved = [{ ...lead, movedTo: "next" }];
  assert.match(sidebar([parentThread], { data: { project: "demo", projects: [{ id: "demo" }], agents: moved, threads: [parentThread] } }), /now in project next/);
  assert.match(renderToStaticMarkup(createElement(ThreadAgents, { thread: parentThread, agents: moved, now: NOW, open() {} })), /now in project next/);
});

test("the snapshot names the project a session moved to, on the older record only", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-moved-");
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state") };
  const entries = ["first", "second"].map(project => ({ project, root: path.join(home, project), url: fake.url, peers: "claude" }));
  for (const entry of entries) mkdirSync(entry.root);
  mkdirSync(path.join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(path.join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify(entries));
  const projects = loadProjects(env, { host: "operator" });
  const address = "claude#" + sessionLabel("mover");
  for (const [index, cfg] of projects.entries()) {
    writeState(path.join(cfg.stateDir, cfg.project, "registry", address + ".json"), {
      id: address, sessionId: "mover", harness: "claude", cwd: entries[index].root, seenAt: Date.now() - (index === 0 ? 60_000 : 0) });
  }
  const ui = createUi({ projects, env });
  t.after(() => ui.close());
  const cardIn = async (project) => (await stateWhere(ui, "project=" + project, data => data.project === project && data.agents?.some(agent => agent.id === address)))
    .agents.find(agent => agent.id === address);
  assert.equal((await cardIn("first")).movedTo, "second");
  assert.equal((await cardIn("second")).movedTo, undefined);
});
