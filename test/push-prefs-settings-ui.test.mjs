// The Settings sheet's push switches render from the stored prefs; the controls are labelled checkboxes with
// tap-sized rows on phones (max-md) and compact rows on desktop.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/push-prefs-settings.tsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)(require, exports);
const { PushPrefsSettings, PUSH_TYPES } = exports;
const render = (props) => renderToStaticMarkup(createElement(PushPrefsSettings, props));

test("with nothing stored every type is on and the project is not muted", () => {
  const html = render({ prefs: { off: [], muted: [] }, project: "demo" });
  assert.deepEqual(PUSH_TYPES.map(([type]) => type), ["decision", "message"]);
  assert.equal([...html.matchAll(/type="checkbox"[^>]*checked=""/g)].length, 2, "two type switches on");
  assert.match(html, /Mute pushes from demo/);
  assert.doesNotMatch(html, /Run failed|PR merged|agent finished/, "types with no emitter are not shown as switches");
});

test("a stored off type and a muted project show as unchecked", () => {
  const html = render({ prefs: { off: ["message"], muted: ["demo"] }, project: "demo" });
  const checked = [...html.matchAll(/<input type="checkbox"[^>]*>/g)].map((m) => /checked=""/.test(m[0]));
  assert.deepEqual(checked, [true, false, true], "decisions on, messages off, mute on");
});

test("without a project there is no mute switch", () => {
  const html = render({ prefs: { off: [], muted: [] } });
  assert.equal([...html.matchAll(/type="checkbox"/g)].length, 2);
  assert.doesNotMatch(html, /Mute pushes/);
});

test("prefs not loaded yet say so and offer no switches", () => {
  const html = render({ project: "demo" });
  assert.match(html, /Loading notification settings/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test("phone rows are tap-sized and desktop rows are compact", () => {
  const html = render({ prefs: { off: [], muted: [] }, project: "demo" });
  assert.match(html, /max-md:min-h-11/, "phone row is at least 44px tall");
  assert.match(html, /min-h-9/, "desktop row keeps the compact height");
  assert.match(html, /max-md:size-5/, "phone checkbox is larger");
});
