// The card of a prompt open in a terminal offers Skip, which only dismisses it, and no Allow or Deny.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createContext, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as a2ui from "../web/lib/a2ui.js";

const require = createRequire(import.meta.url);
const dependencies = {
  "@/components/ui/badge": { Badge: "span" },
  "@/components/ui/button": { Button: "button" },
  "@/components/ui/message": { MessageContent: "div" },
  "@/components/ui/textarea": {}, "@/components/ui/choice-list": {}, "@ui-sdk/react/input": {}, "./mode-menu": {}, "./pattern-graph": {}, "@/lib/a2ui-pr": {},
  "@/lib/utils": { cn: (...names) => names.filter(Boolean).join(" ") },
  "@/lib/a2ui": a2ui,
  "@/components/a2ui/surface": { CARD: "", Surface: ({ fallback }) => fallback, SurfaceContext: createContext({ surfaces: {} }) },
};
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/cards.jsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)((id) => dependencies[id] ?? require(id), exports);

const buttons = (approval) => {
  const now = 1_000_000;
  const base = { id: "abcdefabcdef", harness: "codex", tool: "Bash", summary: "make deploy", expiresAt: now + 60_000, state: "pending", terminal: true, mode: "off" };
  const html = renderToStaticMarkup(createElement(exports.ApprovalCard, { approval: { ...base, ...approval }, now, skip() {}, onDecide() {} }));
  return [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
};

test("an open terminal card offers Skip alone; a closed or runner-owned one offers nothing", () => {
  assert.deepEqual(buttons({}), ["Skip"]);
  assert.deepEqual(buttons({ state: "skipped" }), []);
  assert.deepEqual(buttons({ owned: true }), []);
});
