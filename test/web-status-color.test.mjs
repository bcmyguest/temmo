// The color contract on screen: primary waits on the operator, live is work in progress, done is muted, and the turn spine names its harness.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const WEB = fileURLToPath(new URL("../web", import.meta.url));
const SUFFIXES = ["", ".js", ".jsx", ".ts", ".tsx"];
const when = () => "now";
const loaded = new Map();
await swc.loadBindings();

/** Loads a web module as CommonJS, resolving "@/" and relative imports the way the UI build does. */
function load(file) {
  if (loaded.has(file)) return loaded.get(file);
  const exports = {};
  loaded.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: !file.endsWith(".ts") }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const packages = createRequire(file);
  const resolve = id => {
    if (!id.startsWith("@/") && !id.startsWith(".")) return packages(id);
    const base = id.startsWith("@/") ? join(WEB, id.slice(2)) : join(dirname(file), id);
    const path = SUFFIXES.map(suffix => base + suffix).find(name => existsSync(name) && statSync(name).isFile());
    return load(path);
  };
  new Function("require", "exports", "module", code)(resolve, exports, { exports });
  return exports;
}

const { StateChip } = load(join(WEB, "app/home.jsx"));
const { ActivityRow } = load(join(WEB, "app/activity.jsx"));
const { CompletionRow, LiveRow } = load(join(WEB, "app/chat-message.jsx"));
const { WaitingItem } = load(join(WEB, "app/decisions.jsx"));
const html = (component, props) => renderToStaticMarkup(createElement(component, props));

test("each session state has its own chip; only waiting is primary and only working is live", () => {
  const chips = Object.fromEntries(["waiting", "afk", "working", "idle", "offline"].map(state => [state, html(StateChip, { state })]));
  assert.equal(new Set(Object.values(chips).map(chip => chip.match(/class="([^"]*)"/)[1])).size, 5);
  assert.deepEqual(Object.keys(chips).filter(state => chips[state].includes("text-primary")), ["waiting"]);
  assert.deepEqual(Object.keys(chips).filter(state => chips[state].includes("text-live")), ["working"]);
  assert.match(chips.offline, /border-dashed/);
});

test("a finished turn is muted and a running one is live", () => {
  const row = { agent: "claude#a1", time: 1, turns: 1, text: "Done" };
  const done = html(CompletionRow, { row, when, open() {} });
  assert.doesNotMatch(done, /live|emerald|green/);
  assert.match(html(LiveRow, { row, open() {} }), /text-live/);
});

test("an agent's rows carry its harness on the spine, by tint and by glyph; nested rows and prompts carry none", () => {
  for (const [peer, tint] of [["claude", "claude"], ["codex", "codex"], ["cursor", "cursor"], ["opencode", "opencode"], ["reviewer", "agent"]]) {
    const row = { id: "r", type: "text", agent: peer + "#a1", output: "Reading the client", time: 1 };
    const out = html(ActivityRow, { row, when });
    assert.match(out, new RegExp(`data-spine="${peer}"[^>]*><span aria-hidden="true" class="[^"]*w-0\\.5[^"]*text-${tint}"`));
    assert.match(out, new RegExp(`data-harness="${peer}"`));
    assert.doesNotMatch(html(ActivityRow, { row, when, nested: true }), /data-spine/);
  }
  assert.doesNotMatch(html(ActivityRow, { row: { id: "p", type: "prompt", agent: "claude#a1", input: "Go", time: 1 }, when }), /data-spine/);
});

test("Skip sits inside the card of every question and approval, a terminal one included", () => {
  const now = Date.now();
  const base = { project: "demo", from: "claude", time: 1, key: "abcdefabcdef" };
  const approval = { id: "abcdefabcdef", harness: "claude", tool: "Bash", summary: "make", state: "pending", expiresAt: now + 60_000 };
  const questions = [{ question: "Which?", header: "", multiSelect: false, options: [{ label: "A" }] }];
  for (const item of [{ kind: "Question", question: "abcdefabcdef", body: "Ship it?" }, { kind: "Approval", approval },
    { kind: "Approval", approval: { ...approval, terminal: true } }, { kind: "Approval", approval: { ...approval, questions } }]) {
    const out = html(WaitingItem, { item: { ...base, ...item }, now, action() {} });
    const card = out.slice(out.indexOf("data-card="));
    const at = card.indexOf(">Skip</button>");
    assert.ok(at > 0, "the row offers Skip");
    const inside = card.slice(0, at);
    assert.ok(inside.split("</div>").length <= inside.split("<div").length, "the card is still open where Skip is drawn");
    assert.equal(out.match(/>Skip<\/button>/g).length, 1);
  }
});
