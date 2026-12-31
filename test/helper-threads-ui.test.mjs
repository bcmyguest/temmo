// A thread's row and chat show its helpers; a helper's names the thread it works for (docs/threads.md "Helpers").
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { projectFleet } from "../web/lib/fleet-threads.ts";
import { linkHelpers } from "../web/lib/helper-threads.ts";

const require = createRequire(import.meta.url);
const WEB = new URL("../web/", import.meta.url).pathname;
await swc.loadBindings();
const cache = new Map();
const resolve = base => ["", ".tsx", ".ts", ".jsx", ".js"].map(ext => base + ext).find(file => existsSync(file) && !file.endsWith("/"));
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    filename: file, jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const local = id => {
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
    const found = base && resolve(base.replace(/\.js$/, ""));
    return found ? load(found) : require(id);
  };
  new Function("require", "exports", "module", code)(local, exports, { exports });
  return exports;
}
const { ThreadSidebar } = load(path.join(WEB, "app/thread-sidebar.tsx"));
const { ThreadAgents } = load(path.join(WEB, "app/thread-agents.tsx"));

const NOW = 1_800_000_000_000;
const id = n => "claude#" + String(n).padStart(16, "0");
const seat = (n, fields) => ({ id: id(n), peer: "claude", name: "Agent " + n, online: true, ...fields });
const thread = (n, title, fields) => ({ id: "th_" + String(n).padStart(16, "0"), title, sessions: [id(n)], updatedAt: NOW, createdAt: NOW, ...fields });
const main = thread(1, "Ship the search page");
const helps = { parentThreadId: main.id };
const busy = { lastActivityAt: NOW - 1000 };
const link = projects => linkHelpers(projects.map(([project, threads, agents]) => ({ project, threads, rows: projectFleet(project, threads, agents, [], NOW) }))).threads;
const sidebar = (project, threads, agents, props) => renderToStaticMarkup(createElement(ThreadSidebar, {
  data: { project, projects: [{ id: project }], agents, threads }, selected: { level: "project", project }, now: NOW, navigate() {}, newThread() {}, counts: { waiting: 0, tasks: 0 }, decisions: 0, ...props }));
const shown = html => [...html.matchAll(/data-thread="([^"]+)"/g)].map(match => match[1]);

const agents = { app: [seat(1)], lib: [seat(2, busy), seat(3, { online: false })] };
const linked = link([["app", [main], agents.app], ["lib", [thread(2, "Review the search API", helps), thread(3, "Check the copy", helps)], agents.lib]]);

test("a thread lists its helpers: the live one with its project and state, the finished one behind a row", () => {
  const html = sidebar("app", linked.get("app"), agents.app);
  assert.deepEqual(shown(html), [main.id]);
  assert.match(html, /aria-label="Open helper Review the search API in lib, working"/);
  assert.match(html, /1 helper working/);
  assert.match(html, /1 finished helper</);
  assert.doesNotMatch(html, /Check the copy/);
});

test("the helpers' own project keeps them in one shut group", () => {
  const html = sidebar("lib", linked.get("lib"), agents.lib);
  assert.deepEqual(shown(html), []);
  assert.match(html, /data-group="helpers"[^]*aria-expanded="false"[^]*Helpers/);
});

test("a waiting helper stands under Waiting on you and names its work", () => {
  const waits = seat(2, { pending: [{ id: "q", blocking: true, expiresAt: NOW + 60_000 }] });
  const threads = link([["app", [main], agents.app], ["lib", [thread(2, "Review the search API", helps)], [waits]]]).get("lib");
  const html = sidebar("lib", threads, [waits]);
  assert.deepEqual(shown(html), [threads[0].id]);
  assert.match(html, /Helps Ship the search page in app/);
});

test("a helper in the same project the tree already links to shows once, and the link says it works", () => {
  const child = seat(2, { ...busy, parent: id(1), name: "Side audit" });
  const threads = link([["app", [main, thread(2, "Side work", helps)], [seat(1), child]]]).get("app");
  const html = sidebar("app", threads, [seat(1), child]);
  assert.deepEqual(shown(html), [main.id]);
  assert.match(html, /data-session-link="[^"]+"[^]*working/i);
  assert.doesNotMatch(html, /data-helper=/);
});

test("the thread chat leads to its helpers, and a helper's back to its thread", () => {
  const strip = (row, seats) => renderToStaticMarkup(createElement(ThreadAgents, { thread: row, agents: seats, now: NOW, open() {}, openThread() {} }));
  assert.match(strip(linked.get("app")[0], agents.app), /data-helper-chip="th_0000000000000002"/);
  assert.match(strip(linked.get("lib")[0], agents.lib), /data-parent-thread="th_0000000000000001"[^]*Back to [^]*Ship the search page/);
});
