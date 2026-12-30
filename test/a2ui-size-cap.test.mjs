// The A2UI size cap: one huge agent-sent message shows the too-large card instead of reaching the renderer's zod validation.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageProcessor } from "@a2ui/web_core/v0_9";
import { A2UI_VERSION, approvalOperations, approvalSurfaceId } from "../web/lib/a2ui.js";
import { temmoCatalog, OptionPickerApi } from "../web/lib/a2ui-catalog.js";
import { MAX_ARRAY_ENTRIES, MAX_JSON_BYTES, exceedsCap } from "../web/lib/a2ui-size.js";

const TOO_LARGE = "This agent sent a screen that is too large to show.";
const NOW = Date.parse("2026-11-21T10:00:00Z");
const ID = "0123456789ab";

// Loads the real Surface through swc; the lazy renderer is a stub that records whether the gate let a surface through.
const require = createRequire(import.meta.url);
const WEB = new URL("../web/", import.meta.url).pathname;
await swc.loadBindings();
const cache = new Map();
const resolve = (base) => ["", ".tsx", ".ts", ".jsx", ".js"].map(ext => base + ext).find(file => existsSync(file) && !file.endsWith("/"));
let rendererMounts = 0;
const stubs = new Map([[path.join(WEB, "components/a2ui/surface-renderer.jsx"), { __esModule: true, default: () => { rendererMounts += 1; return null; } }]]);
function load(file) {
  if (stubs.has(file)) return stubs.get(file);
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
const { Surface, SurfaceContext } = load(path.join(WEB, "components/a2ui/surface.jsx"));

function renderSurface(id, operations) {
  return renderToStaticMarkup(createElement(SurfaceContext.Provider,
    { value: { surfaces: { [id]: operations }, submit: () => {}, disabled: false } },
    createElement(Surface, { id, fallback: createElement("div", null, "fallback card") })));
}

// Runs the operations through the A2UI processor, the validation the renderer performs.
function validate(operations) {
  return new MessageProcessor([temmoCatalog([OptionPickerApi])]).processMessagesWithErrors(operations);
}

test("a normal surface still renders and passes the A2UI processor", () => {
  const operations = approvalOperations({ id: ID, harness: "claude", tool: "Bash", summary: "rm -rf build", state: "pending", expiresAt: NOW + 60_000 }, NOW);
  assert.deepEqual(validate(operations), []);
  assert.equal(exceedsCap(operations), false);
  const html = renderSurface(approvalSurfaceId(ID), operations);
  assert.match(html, new RegExp(`data-surface="${approvalSurfaceId(ID)}"`));
  assert.doesNotMatch(html, /too large/);
});

test("an array of 2001 bad elements is refused and zod is never called", () => {
  const list = Array.from({ length: MAX_ARRAY_ENTRIES + 1 }, (_, i) => ({ bad: i }));
  const operations = [{ version: A2UI_VERSION, updateDataModel: { surfaceId: "s1", path: "/", value: { list } } }];
  assert.equal(exceedsCap(operations), true);
  // The cap counts nested arrays too, and lets exactly MAX_ARRAY_ENTRIES entries through.
  assert.equal(exceedsCap([{ a: { b: [list] } }]), true);
  assert.equal(exceedsCap([{ list: Array.from({ length: MAX_ARRAY_ENTRIES }, () => ({})) }]), false);

  const original = MessageProcessor.prototype.processMessagesWithErrors;
  let calls = 0;
  MessageProcessor.prototype.processMessagesWithErrors = function (...args) { calls += 1; return original.apply(this, args); };
  try {
    const html = renderSurface("s1", operations);
    assert.match(html, new RegExp(TOO_LARGE.replace(".", "\\.")));
    assert.equal(rendererMounts, 0, "the renderer never mounts for a refused surface");
    assert.equal(calls, 0, "validation never sees the refused data");
    // The spy counts real calls: validating here directly is what the renderer would have run.
    validate(operations);
    assert.ok(calls >= 1, "the spy counts a direct validation call");
  } finally {
    MessageProcessor.prototype.processMessagesWithErrors = original;
  }
});

test("JSON text over 256 KB is refused", () => {
  const operations = [{ version: A2UI_VERSION, updateComponents: { surfaceId: "s1", components: [{ id: "t", component: "Text", text: "x".repeat(MAX_JSON_BYTES) }] } }];
  assert.equal(exceedsCap(operations), true);
  // Just under the cap, the same surface passes.
  assert.equal(exceedsCap([{ version: A2UI_VERSION, updateComponents: { surfaceId: "s1", components: [{ id: "t", component: "Text", text: "x".repeat(MAX_JSON_BYTES - 4096) }] } }]), false);
  const html = renderSurface("s1", operations);
  assert.match(html, new RegExp(TOO_LARGE.replace(".", "\\.")));
  assert.equal(rendererMounts, 0);
});

test("100,000 nested arrays neither crash the check nor the card", () => {
  let deep = [];
  for (let i = 0; i < 100_000; i++) deep = [deep];
  const operations = [{ version: A2UI_VERSION, updateDataModel: { surfaceId: "s1", path: "/", value: deep } }];
  let verdict;
  assert.doesNotThrow(() => { verdict = exceedsCap(operations); });
  assert.equal(typeof verdict, "boolean");
  // Over or under the cap, the page answers without a stack overflow.
  assert.doesNotThrow(() => {
    const html = renderSurface("s1", operations);
    assert.ok(html.includes(TOO_LARGE) || html.includes(`data-surface="s1"`));
  });
});