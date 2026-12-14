// A failed PR listing shows its error alone: "No open PRs into main." next to it would claim a list that never loaded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const dependencies = {
  "@/components/ui/button": { Button: "button" },
  "./chat-api": { api: async () => ({}) },
};
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/land-panel.jsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)((id) => dependencies[id] ?? require(id), exports);
const { LandPanel } = exports;

const render = (props) => renderToStaticMarkup(createElement(LandPanel, { busy: false, result: "", onMerge() {}, ...props }));

test("a failed listing shows the error without the empty-list line", () => {
  const html = render({ state: { prs: [], error: "The GitHub CLI (gh) is not installed or not on PATH." } });
  assert.match(html, /The GitHub CLI \(gh\) is not installed/);
  assert.doesNotMatch(html, /No open PRs into main/);
});

test("an empty listing without an error still says there are no open PRs", () => {
  assert.match(render({ state: { prs: [] } }), /No open PRs into main/);
});
