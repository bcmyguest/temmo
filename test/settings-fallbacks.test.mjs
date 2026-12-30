// The Settings page's fallback models: GET and PUT /api/fallbacks write only defaults.json "fallbacks", with a backup, and
// the page lists that order and edits it (move, remove, add). The concurrency form no longer shows or saves them.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const require = createRequire(import.meta.url);
await swc.loadBindings();
// settings.tsx imports local modules by the app's own specifiers; the swc output asks the require passed in, so
// they are stubbed here the way the other component tests stub their dependencies (test/agenda.test.mjs).
const dependencies = {
  "@/components/ui/choice-list": { ChoiceList: () => null },
  "./setting-switch": { useSetting: () => ({ settings: null, error: "", busy: false, load: async () => {}, save: async () => false }) },
};
async function load(name) {
  const { code } = await swc.transform(readFileSync(new URL("../web/app/" + name, import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const exports = {};
  new Function("require", "exports", code)(id => dependencies[id] ?? require(id), exports);
  return exports;
}
const settings = await load("settings.tsx");
const concurrency = await load("concurrency.tsx");

const origin = "https://ui.example.test";
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };
const BEFORE = { url: "http://127.0.0.1:8794", fallbacks: ["claude:claude-haiku-5-5"], concurrency: { lanes: 4 } };

function request(method, body, { login = "op", sameOrigin = true, contentType = "application/json" } = {}) {
  return new Request(origin + "/api/fallbacks", {
    method,
    headers: { ...(login ? { "x-test-login": login } : {}), ...(sameOrigin ? { origin } : {}), "content-type": contentType },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const config = tempDir(t, "temmo-fallbacks-");
  const env = peerEnv(fake, { peer: "operator", XDG_CONFIG_HOME: config });
  const dir = join(config, "temmo");
  const file = join(dir, "defaults.json");
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(BEFORE, null, 2) + "\n");
  const ui = createUi({ cfg: loadConfig(env), allowedOrigin: origin, env, auth, hosted: false });
  t.after(() => ui.close());
  const backups = () => readdirSync(dir).filter((name) => name.startsWith("defaults.json.bak-"));
  return { ui, dir, file, backups, read: () => readFileSync(file, "utf8") };
}

test("GET answers the fallbacks in the file, in order", async (t) => {
  const { ui, file } = await setup(t);
  const response = await ui.fallbacks(request("GET"));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body.fallbacks, BEFORE.fallbacks);
  assert.equal(body.file, file);
  assert.equal("concurrency" in body, false, "the page reads only the fallbacks");
});

test("a PUT writes the new order, keeps every other key, and backs the old file up", async (t) => {
  const { ui, dir, backups, read } = await setup(t);
  const before = read();
  const order = ["codex", "claude:claude-opus-5-5", "cursor"];
  const response = await ui.fallbacks(request("PUT", { fallbacks: order }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body.fallbacks, order);
  assert.deepEqual(JSON.parse(read()), { ...BEFORE, fallbacks: order });
  assert.equal(backups().length, 1);
  assert.match(backups()[0], /^defaults\.json\.bak-\d+$/);
  assert.equal(readFileSync(join(dir, backups()[0]), "utf8"), before, "the backup holds the file as it was");
  assert.equal(body.backup, join(dir, backups()[0]));
});

test("an empty list clears the fallbacks and keeps the rest of the file", async (t) => {
  const { ui, read } = await setup(t);
  const response = await ui.fallbacks(request("PUT", { fallbacks: [] }));
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(read()), { ...BEFORE, fallbacks: [] });
});

test("a list that is not an array, or names an unknown harness or model, changes nothing", async (t) => {
  const { ui, backups, read } = await setup(t);
  const before = read();
  for (const body of [{ fallbacks: "claude" }, { fallbacks: ["claude:", 3] }, { fallbacks: ["bogus"] }, { fallbacks: ["claude:claude-haiku-5-5", "nope:x"] }, {}]) {
    const response = await ui.fallbacks(request("PUT", body));
    const answer = await response.json();
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match(answer.error, /fallbacks/, JSON.stringify(body));
  }
  assert.equal(read(), before);
  assert.deepEqual(backups(), []);
});

test("a write without sign-in, from another origin, or not as JSON is refused", async (t) => {
  const { ui, backups, read } = await setup(t);
  const before = read();
  assert.equal((await ui.fallbacks(request("PUT", { fallbacks: ["cursor"] }, { login: null }))).status, 401);
  assert.equal((await ui.fallbacks(request("PUT", { fallbacks: ["cursor"] }, { sameOrigin: false }))).status, 403);
  assert.equal((await ui.fallbacks(request("PUT", "fallbacks=cursor", { contentType: "text/plain" }))).status, 415);
  assert.equal((await ui.fallbacks(request("DELETE"))).status, 405);
  assert.equal(read(), before);
  assert.deepEqual(backups(), []);
});

test("the page shows the fallbacks in order, each with move and remove controls and an add field", () => {
  const html = renderToStaticMarkup(createElement(settings.FallbacksBody, {
    loaded: { status: "ready", view: { file: "/home/op/.config/temmo/defaults.json", fallbacks: ["codex", "claude:claude-opus-5-5"], problems: [] } },
  }));
  assert.ok(html.indexOf(">codex<") < html.indexOf(">claude:claude-opus-5-5<"), "codex is listed first");
  assert.match(html, /aria-label="Move codex up"/);
  assert.match(html, /aria-label="Move claude:claude-opus-5-5 down"/);
  assert.match(html, /aria-label="Remove claude:claude-opus-5-5"/);
  assert.match(html, /aria-label="Add a harness or harness:model"/);
  assert.match(html, /\/home\/op\/\.config\/temmo\/defaults\.json/);
  assert.match(renderToStaticMarkup(createElement(settings.FallbacksBody, { loaded: { status: "ready", view: { file: "/f", fallbacks: [], problems: [] } } })), /No fallbacks are set/);
  assert.match(renderToStaticMarkup(createElement(settings.FallbacksBody, { loaded: { status: "loading" } })), /Loading fallbacks/);
  assert.match(renderToStaticMarkup(createElement(settings.FallbacksBody, { loaded: { status: "error", error: "Sign in" } })), /Could not load fallbacks: Sign in/);
});

test("moving a row swaps it with its neighbour and leaves the ends alone", () => {
  const list = ["a", "b", "c"];
  assert.deepEqual(settings.moveItem(list, 1, -1), ["b", "a", "c"]);
  assert.deepEqual(settings.moveItem(list, 1, 1), ["a", "c", "b"]);
  assert.deepEqual(settings.moveItem(list, 0, -1), ["a", "b", "c"]);
  assert.deepEqual(settings.moveItem(list, 2, 1), ["a", "b", "c"]);
  assert.deepEqual(list, ["a", "b", "c"], "the list passed in is not changed");
});

test("the concurrency form no longer shows the fallbacks row or its hint", () => {
  const html = renderToStaticMarkup(createElement(concurrency.ConcurrencyBody, {
    loaded: { status: "ready", view: { file: "/f", exists: true, set: [], limits: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} }, spawn: { children: 4, depth: 2 }, problems: [] } },
  }));
  assert.doesNotMatch(html, /Fallback models, in order/);
  assert.doesNotMatch(html, /and <code>fallbacks<\/code>/);
});

test("the row controls are ui-sdk Buttons, not bare buttons", () => {
  const source = readFileSync(new URL("../web/app/settings.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /<button[\s>]/);
  assert.match(source, /<Button type="button" aria-label=\{`Move/);
  assert.match(source, /<Button type="button" aria-label=\{`Remove/);
});

test("the app menu opens a Settings sheet from the console", () => {
  const sidebar = readFileSync(new URL("../web/app/thread-sidebar.tsx", import.meta.url), "utf8");
  const console = readFileSync(new URL("../web/app/chat-console.jsx", import.meta.url), "utf8");
  assert.match(sidebar, /openSettings\?: \(\) => void/);
  assert.match(sidebar, /onSelect=\{openSettings\}[^]*?>Settings</);
  assert.match(console, /openSettings: \(\) => setSettingsOpen\(true\)/);
  assert.match(console, /<Sheet open=\{settingsOpen\} onOpenChange=\{setSettingsOpen\}>/);
  assert.match(console, /<FallbacksSettings\/>/);
});
