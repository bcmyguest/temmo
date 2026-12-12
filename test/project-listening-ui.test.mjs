// Project chat's audience controls (web/app/project-listening.tsx), rendered without a browser: the listening trigger
// counts online registered sessions, and a post's seen-by mark is plain text at zero and a popover trigger above it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as projectChat from "../lib/project-chat.ts";

const require = createRequire(import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/project-listening.tsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const local = {
  "../../lib/project-chat": projectChat,
  "@/lib/thread-groups": { shortName: (agent) => agent?.name || "" },
  "@/lib/utils": { cn: (...names) => names.filter(Boolean).join(" ") },
  "./chat-shared": { Dot: ({ online }) => createElement("span", { "data-dot": online ? "on" : "off" }), short: (id) => id.split("#")[1]?.slice(0, 6) || id },
};
const exports = {};
new Function("require", "exports", code)((name) => local[name] ?? require(name), exports);
const { ListeningAgents, SeenBy, seenLabel } = exports;

const agents = [
  { id: "claude#aaaaaaaaaaaaaaaa", session: "aaaaaaaaaaaaaaaa", online: true, registered: true, name: "Layout" },
  { id: "codex#bbbbbbbbbbbbbbbb", session: "bbbbbbbbbbbbbbbb", online: false, registered: true },
];
const html = (element) => renderToStaticMarkup(element);
const open = () => {};

test("seenLabel names the count in words, singular and plural", () => {
  assert.equal(seenLabel(0), "Not seen yet");
  assert.equal(seenLabel(1), "Seen by 1 agent");
  assert.equal(seenLabel(3), "Seen by 3 agents");
});

test("the seen-by mark: nothing outside project chat, plain text at zero, a popover trigger once read", () => {
  assert.equal(html(createElement(SeenBy, { agents, open })), "");
  const none = html(createElement(SeenBy, { readers: [], agents, open }));
  assert.match(none, /data-seen-by="0"[^>]*>Not seen yet</);
  assert.doesNotMatch(none, /<button/);
  const one = html(createElement(SeenBy, { readers: ["claude#aaaaaaaaaaaaaaaa"], agents, open }));
  assert.match(one, /<button[^>]*aria-haspopup="dialog"[^>]*>Seen by 1 agent<\/button>/);
  assert.match(one, /aria-expanded="false"/);
});

test("the listening trigger counts online registered sessions and says so when none listen", () => {
  assert.match(html(createElement(ListeningAgents, { agents, open })), /<button[^>]*data-listening="1"[^>]*>.*1 listening<\/button>/);
  const none = html(createElement(ListeningAgents, { agents: agents.map((agent) => ({ ...agent, online: false })), open }));
  assert.match(none, /data-listening="0"[^>]*>.*No agents listening<\/button>/);
  assert.match(none, /data-dot="off"/);
});

test("no em dash in the copy", () => {
  assert.doesNotMatch(readFileSync(new URL("../web/app/project-listening.tsx", import.meta.url), "utf8"), /\u2014/);
});
