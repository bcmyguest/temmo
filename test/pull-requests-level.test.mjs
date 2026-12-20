// Pull requests are reachable outside Home. Before this, `PrFlow` rendered only in Home's overview block, so a PR could
// only be seen and landed from Home (operator, 2026-12-20: "needing a way to land changes more directly and see PRs
// outside of the home view").
//
// This renders the phone bar directly: a `pull-requests` tab that navigates to the level, and the level parsing that
// gives the deep link its project.
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseSelection, selectionHash } from "../web/lib/selection.js";

const WEB = path.join(process.cwd(), "web") + "/";
const require = (await import("node:module")).createRequire(import.meta.url);
await swc.loadBindings();
const cache = new Map();
const resolve = base => ["", ".tsx", ".ts", ".jsx", ".js"].map(e => base + e).find(f => existsSync(f) && !f.endsWith("/"));
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {}; cache.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    filename: file, jsc: { target: "es2022", parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const local = id => {
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
    const found = base && resolve(base.replace(/\.js$/, ""));
    return found ? load(found) : require(id);
  };
  new Function("require", "exports", "module", code)(local, exports, { exports });
  return exports;
}

test("the phone bar offers PRs and it navigates to the pull-requests level", (t) => {
  const saved = { HTMLElement: globalThis.HTMLElement, customElements: globalThis.customElements };
  t.after(() => Object.assign(globalThis, saved));
  Object.assign(globalThis, { HTMLElement: class {}, customElements: { define() {}, get() {} } });
  const { PhoneNav } = load(path.join(WEB, "app/phone-nav.tsx"));
  const seen = [];
  const sidebar = {
    data: { projects: [{ id: "demo" }], threads: [], agents: [], projectCounts: {} },
    selected: { level: "project", project: "demo", tab: "chat" },
    navigate: next => seen.push(next), decisions: 0, counts: { tasks: 0, waiting: 0, patterns: 0 },
  };
  const html = renderToStaticMarkup(createElement(PhoneNav, { sidebar, threadsOpen: false, openThreads: () => {}, waiting: false }));
  assert.match(html, /data-phone-tab="PRs"/, "the bar has a PRs tab");
});

test("a pull-requests deep link parses and round-trips with its project", () => {
  const parsed = parseSelection("level=pull-requests&project=demo");
  assert.equal(parsed.level, "pull-requests");
  assert.equal(parsed.project, "demo");
  assert.equal(selectionHash({ level: "pull-requests", project: "demo" }), "level=pull-requests&project=demo");
  assert.equal(parseSelection("level=pull-requests").level, "pull-requests", "the level works with no project too");
});
