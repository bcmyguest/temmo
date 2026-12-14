import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

async function loadLandReviews() {
  await swc.loadBindings();
  const { code } = await swc.transform(readFileSync(new URL("../web/app/land-reviews.jsx", import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const require = createRequire(import.meta.url);
  const components = {};
  new Function("require", "exports", code)(id => id === "@/components/ui/button" ? { Button: "button" } : require(id), components);
  return components;
}

const { LandReviews, landPreviewLines } = await loadLandReviews();
const preview = [{ project: "demo", id: "pm-merge-gate" }, { project: "demo", id: "ordinary" }];
const landing = { running: false, receipts: [], finished: false };

test("the preview names each review as project/id", () => {
  assert.deepEqual(landPreviewLines(preview), ["demo/pm-merge-gate", "demo/ordinary"]);
  assert.deepEqual(landPreviewLines(undefined), []);
});

test("the bulk land starts closed: no confirm and no PR count before the button is pressed", () => {
  const html = renderToStaticMarkup(createElement(LandReviews, { landing, preview, onLand: () => {} }));
  assert.match(html, /Open PRs for green reviews/);
  assert.doesNotMatch(html, /alertdialog/);
  assert.doesNotMatch(html, /Open 2 PRs/);
});
