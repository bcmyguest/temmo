import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadProjects } from "../lib/config.ts";
import { permissionChoice } from "../web/lib/new-session.js";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const ID = "44444444-2222-4333-8444-555555555555";
const FAKE = (name) => `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.FAKE_RECORD + "/${name}.jsonl", JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
console.log(JSON.stringify({ session_id: "${ID}" }));
console.log("Started background session ${ID}");
`;

// A UI with fake claude and cursor CLIs and a recording runner; defaults and project hold the permissionDefault settings.
async function setup(t, { defaults = {}, project = {}, env: extra = {} } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-perm-ui-");
  const bin = path.join(home, "bin");
  const root = path.join(home, "project");
  const record = path.join(home, "record");
  const runtime = path.join(home, "run");
  for (const dir of [bin, root, record, path.join(root, ".git"), path.join(home, ".config", "temmo"), path.join(runtime, "temmo")]) mkdirSync(dir, { recursive: true });
  for (const name of ["claude", "cursor-agent", "git"]) {
    writeFileSync(path.join(bin, name), FAKE(name));
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(path.join(runtime, "temmo", "runner.sock"), "");
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,cursor", ...project }]));
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ startPlace: "folder", codeMode: false, ...defaults }));
  const env = { HOME: home, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_RECORD: record, XDG_RUNTIME_DIR: runtime, TEMMO_STATE_DIR: path.join(home, "state"), ...extra };
  const starts = [];
  const runner = () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "cursor#0123456789abcdef", permissionMode: input.permissionMode ?? "supervised" } }; } });
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, runner, runnerStarts: true });
  t.after(() => ui.close());
  const post = async (body) => {
    const response = await ui.handle(new Request(`${base}/api/start`, {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", prompt: "go", place: "folder", ...body }),
    }), "start");
    return { status: response.status, body: await response.json() };
  };
  const get = async (query = "", method = "GET") => {
    const response = await ui.permissionDefault(new Request(`${base}/api/permission-default${query}`, { method, headers: { Origin: base } }));
    return { status: response.status, body: await response.json() };
  };
  return { post, get, starts, record };
}

async function recorded(record, name) {
  for (let i = 0; i < 200; i++) {
    const file = path.join(record, name + ".jsonl");
    if (existsSync(file)) return readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    await delay(20);
  }
  throw new Error("fake " + name + " never ran");
}

test("GET /api/permission-default answers the global and project settings and each harness's resolved mode", async (t) => {
  const { get } = await setup(t, { defaults: { permissionDefault: "auto" }, project: { permissionDefault: "accept-edits" } });
  const { status, body } = await get();
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.key, "permissionDefault");
  assert.deepEqual(body.order, ["supervised", "accept-edits", "auto", "full-access"]);
  assert.equal(body.global, "auto");
  assert.equal(body.projects.length, 1);
  const [demo] = body.projects;
  assert.equal(demo.project, "demo");
  assert.equal(demo.value, "accept-edits");
  assert.deepEqual(demo.harnesses.codex, { modes: ["supervised", "accept-edits", "auto", "full-access"], mode: "accept-edits", requested: "accept-edits", source: "project" });
  assert.deepEqual(demo.harnesses.cursor, { modes: ["supervised", "auto"], mode: "supervised", requested: "accept-edits", source: "project" });
  assert.equal((await get("?project=demo")).body.projects[0].project, "demo");
});

test("GET falls back to claudePermissionMode for Claude and supervised elsewhere, and rejects bad requests", async (t) => {
  const { get } = await setup(t, { defaults: { claudePermissionMode: "inherit" } });
  const { body } = await get();
  assert.equal(body.global, null);
  assert.deepEqual(body.projects[0].harnesses.claude, { modes: ["supervised", "accept-edits", "auto", "full-access"], mode: null, claude: "inherit", source: "claudePermissionMode" });
  assert.deepEqual(body.projects[0].harnesses.opencode, { modes: ["supervised", "accept-edits", "full-access"], mode: "supervised", source: "fallback" });
  assert.equal((await get("?project=nope")).status, 404);
  assert.equal((await get("", "POST")).status, 405);
});

test("GET names an invalid value in problems", async (t) => {
  const { get } = await setup(t, { defaults: { permissionDefault: "yolo" } });
  const { status, body } = await get();
  assert.equal(status, 200);
  assert.match(body.problems[0], /defaults.json permissionDefault must be one of/);
});

test("a runner start takes the global default, falls back to a safer mode, and answers with the mode it got", async (t) => {
  const { post, starts } = await setup(t, { defaults: { permissionDefault: "auto" } });
  // Cursor has Smart Auto (--auto-review), so a global `auto` is the mode it gets, with no fallback warning.
  const started = await post({ harness: "cursor" });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.equal(starts[0].permissionMode, "auto");
  assert.equal(started.body.permissionMode, "auto");
  assert.equal(started.body.permissionSource, "global");
  assert.equal(started.body.warning, undefined);
  // A default the harness lacks still falls back to the next safer mode it has, and says so.
  const lacking = await setup(t, { defaults: { permissionDefault: "accept-edits" } });
  const fell = await lacking.post({ harness: "cursor" });
  assert.equal(fell.status, 201, JSON.stringify(fell.body));
  assert.equal(fell.body.permissionMode, "supervised");
  assert.equal(fell.body.warning, "cursor has no accept-edits; started supervised");
});

test("a Claude CLI start passes the project default's Claude name, over claudePermissionMode", async (t) => {
  const { post, record } = await setup(t, { defaults: { permissionDefault: "auto", claudePermissionMode: "bypassPermissions" }, project: { permissionDefault: "accept-edits" } });
  const started = await post({ harness: "claude" });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.equal(started.body.permissionMode, "accept-edits");
  const { argv } = (await recorded(record, "claude"))[0];
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "acceptEdits");
});

test("a per-thread pick beats the defaults", async (t) => {
  const { post, record } = await setup(t, { defaults: { permissionDefault: "auto" } });
  const started = await post({ harness: "claude", permissionMode: "supervised" });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.equal(started.body.permissionSource, "thread");
  const { argv } = (await recorded(record, "claude"))[0];
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "default");
});

test("without a permissionDefault a Claude start keeps claudePermissionMode and its answer adds no mode", async (t) => {
  const { post, record } = await setup(t, { defaults: { claudePermissionMode: "acceptEdits" } });
  const started = await post({ harness: "claude" });
  assert.equal(started.status, 201);
  assert.equal("permissionMode" in started.body, false);
  const { argv } = (await recorded(record, "claude"))[0];
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "acceptEdits");
});

test("a start refuses a mode the harness lacks and a pick alongside permission", async (t) => {
  const { post, starts } = await setup(t, { defaults: { permissionDefault: "full-access" } });
  // Cursor has Smart Auto now, so accept-edits is the mode it lacks.
  assert.match((await post({ harness: "cursor", permissionMode: "accept-edits" })).body.error, /permissionMode "accept-edits" is not available/);
  assert.match((await post({ harness: "claude", permissionMode: "auto", permission: "default" })).body.error, /not both/);
  assert.match((await post({ harness: "cursor", permissionMode: "supervised", startMode: "plan" })).body.error, /Agent starts only/);
  assert.equal(starts.length, 0);
});

test("TEMMO_ALLOW_HOST_AGENT=1 lets a full-access default start on the host", async (t) => {
  const { post, record } = await setup(t, { defaults: { permissionDefault: "full-access" }, env: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  const started = await post({ harness: "claude" });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const { argv } = (await recorded(record, "claude"))[0];
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "bypassPermissions");
});

test("the composer picker shows the resolved default, a pick, and fixed full-access in OpenShell", () => {
  const defaults = { harnesses: {
    claude: { modes: ["supervised", "accept-edits", "auto", "full-access"], mode: "auto", source: "fallback" },
    cursor: { modes: ["supervised", "auto"], mode: "auto", requested: "auto", source: "global" },
  } };
  assert.deepEqual(permissionChoice(defaults, "cursor"), { current: "auto", label: "auto", modes: ["supervised", "auto"], fixed: false, source: "global", send: {} });
  assert.deepEqual(permissionChoice(defaults, "claude", { pick: "accept-edits" }).send, { permissionMode: "accept-edits" });
  assert.equal(permissionChoice(defaults, "claude", { codeMode: true }).current, "supervised", "a Claude code-mode start runs supervised by default");
  assert.equal(permissionChoice(defaults, "claude", { place: "openshell" }).current, "full-access");
  assert.equal(permissionChoice(defaults, "claude", { mode: "plan" }), null);
  assert.equal(permissionChoice(defaults, "cursor", { pick: "accept-edits" }).send.permissionMode, undefined, "a pick the harness lacks is dropped");
  assert.equal(permissionChoice(undefined, "claude"), null);
});
