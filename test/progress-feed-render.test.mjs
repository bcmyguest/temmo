// Recent progress in markup: the page says what it holds, groups posts by day, and each post is one link.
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

const NOW = Date.parse("2026-12-30T15:00:00");
const DAY = 86_400_000;
const post = (id, time, body) => ({ id, time: time / 1000, from: "claude#0123456789abcdef", body, project: "demo" });

test("the feed names what it holds, groups posts under Today and a date, and links each post once", () => {
  const { ProgressFeed } = load(path.join(WEB, "app/progress-feed.tsx"));
  const posts = [post("a", NOW - 60_000, "PR opened"), post("b", NOW - 2 * 3_600_000, "Tests pass"), post("y", NOW - DAY - 3_600_000, "Yesterday milestone"), post("c", NOW - 2 * DAY, "Old milestone")];
  const html = renderToStaticMarkup(createElement(ProgressFeed, { posts, now: NOW }));
  assert.match(html, />Updates your agents posted <span[^>]*>4</);
  assert.doesNotMatch(html, /Newest first/);
  assert.match(html, />Today</);
  assert.match(html, />Yesterday</, "posts from the day before get their own heading");
  assert.equal((html.match(/<a /g) || []).length, 4, "one link per post");
  assert.equal((html.match(/<\/a>/g) || []).length, 4);
  assert.match(html, /min-h-11/, "each post is a 44 px target");
  assert.match(html, /Old milestone/, "a long or old post keeps its text");
});

test("the empty feed says what appears here and what makes it appear", () => {
  const { ProgressFeed } = load(path.join(WEB, "app/progress-feed.tsx"));
  const html = renderToStaticMarkup(createElement(ProgressFeed, { posts: [], now: NOW }));
  assert.match(html, /Agents post here at each milestone while you are Away/);
  assert.doesNotMatch(html, /AFK/);
});
