// The Home view tabs must keep the wrapper the stylesheet keys on: `fleet-tabs` in web/app/shadcn.css only matches
// while web/app/fleet-tabs.tsx renders that class, and without it the bar is unstyled and shows no selected tab.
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

test("the Home tabs keep the wrapper the stylesheet keys on", () => {
  const { FleetTabs } = load(path.join(WEB, "app/fleet-tabs.tsx"));
  const html = renderToStaticMarkup(createElement(FleetTabs, { view: "home", navigate: () => {} }));
  assert.match(html, /class="fleet-tabs"/);
  assert.match(html, /role="tablist"/);
  // The selected tab must be identifiable to the stylesheet, which has no class of its own to go on.
  assert.match(html, /aria-selected="true"/);
  assert.match(html, />Agents</);
  assert.match(html, />Recent progress</);
});
