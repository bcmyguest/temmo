// The console renders on the server under a modern target, so a const read before its declaration (a TDZ error) fails here
// instead of blanking the phone UI. swc's default es5 target turns const into var and would hide it.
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

test("the console renders with a thread open", (t) => {
  // @a2ui/react defines custom elements at load; the server render needs only these names to exist.
  const saved = { HTMLElement: globalThis.HTMLElement, customElements: globalThis.customElements, location: globalThis.location };
  t.after(() => Object.assign(globalThis, saved));
  Object.assign(globalThis, { HTMLElement: class {}, customElements: { define() {}, get() {} }, location: { hash: "#/p/demo/thread/t1" } });
  const { Console } = load(path.join(WEB, "app/chat-console.jsx"));
  const html = renderToStaticMarkup(createElement(Console, { account: { user: "operator" } }));
  assert.match(html, /aria-label="Projects and threads"/);
});
