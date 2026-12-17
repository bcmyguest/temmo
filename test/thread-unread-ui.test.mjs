// The bell's unread count (docs/threads.md "Unread"): the number beside the bell, its label, and the Unread menu line.
// A thread's ended sessions fold behind one "N ended sessions" row, shut unless the open session is among them.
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
const { NotifyToggle } = load(path.join(WEB, "app/notify.jsx"));

const render = (props) => renderToStaticMarkup(createElement(NotifyToggle, { level: "all", decisions: [], now: 1, ...props }));

test("the bell shows the unread thread count, capped at 99+, in its label", () => {
  const one = render({ unread: 1 });
  assert.match(one, /data-unread-threads[\s\S]*?>1<\/span>/);
  assert.match(one, /aria-label="1 unread thread · /);
  assert.match(render({ unread: 120 }), /data-unread-threads[\s\S]*?>99\+<\/span>/);
});

test("no unread threads: no count beside the bell", () => {
  assert.doesNotMatch(render({ unread: 0 }), /data-unread-threads/);
});
