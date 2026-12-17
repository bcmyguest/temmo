// An unread thread row (docs/threads.md "Unread"): a bold title and a dot labelled Unread, so the state never rests on weight
// or color alone. The row's classes carry no width breakpoint for either, so phone and desktop show the same cue.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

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
    filename: file, jsc: { target: "es2022", parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const local = (id) => {
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
    const found = base && resolve(base.replace(/\.js$/, ""));
    return found ? load(found) : require(id);
  };
  new Function("require", "exports", "module", code)(local, exports, { exports });
  return exports;
}

const { ThreadItem } = load(path.join(WEB, "app/thread-sidebar.tsx"));
const render = (row) => renderToStaticMarkup(createElement(ThreadItem, {
  row: { id: "t1", title: "Fix the bell", sessions: [], shown: "active", agents: [], harnesses: [], ...row },
  all: [], selected: { level: "project", project: "demo" }, now: 2000, navigate: () => {}, project: "demo", rename: () => {},
}));

test("an unread row shows a bold title and a dot labelled Unread", () => {
  const html = render({ unread: true });
  assert.match(html, /role="img" aria-label="Unread" data-unread="true"/);
  assert.match(html, /class="[^"]*font-bold[^"]*" title="Fix the bell"/);
  assert.doesNotMatch(html, /data-unread="true"[^>]*class="[^"]*(max-md|md):hidden/);
});

test("a read row has neither the dot nor the bold title", () => {
  const html = render({ unread: false });
  assert.doesNotMatch(html, /data-unread/);
  assert.doesNotMatch(html, /font-bold/);
});
