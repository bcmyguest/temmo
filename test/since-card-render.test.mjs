// The Since card's "N more" control in markup: it says whether the folded rows show and keeps one control for both states.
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

test("N more is a toggle that starts collapsed and says so", () => {
  const { SinceCard } = load(path.join(WEB, "app/since-card.jsx"));
  const row = (id, at) => ({ kind: "failed", title: "Run " + id, project: "demo", at, session: "codex#" + id });
  const since = { at: 1, rows: [row("a", 3)], more: 2, folded: [row("b", 2), row("c", 1)], cut: 0 };
  const html = renderToStaticMarkup(createElement(SinceCard, { since, openSession: () => {}, navigate: () => {}, action: async () => {} }));
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, />2 more</);
  assert.doesNotMatch(html, /Show fewer/);
});
