// The shared Cursor lookup when another tool owns the `agent` and `cursor-agent` names on PATH. Every install is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolSources } from "../lib/builder.ts";
import { cursorInstall, foreignCursor, newestCursor, treeOf } from "../lib/cursor-install.ts";
import { checkHarnesses } from "../lib/doctor/tools.ts";
import { cursorModels } from "../lib/models.ts";
import { askReflect } from "../lib/reflect.ts";
import { availableHarnesses } from "../lib/sessions/launch.ts";
import { defaultWhich, HARNESSES, installedHarness } from "../lib/setup.ts";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const helper = (name) => fileURLToPath(new URL(`./helpers/${name}`, import.meta.url));
const OPENSHELL = helper("fake-openshell.mjs");
const CURSOR = helper("fake-cursor-agent.mjs");
for (const file of [OPENSHELL, CURSOR]) chmodSync(file, 0o755);
const NODE_DIR = path.dirname(process.execPath);

function script(file, body = "#!/bin/sh\nexit 0\n") {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body, { mode: 0o755 });
  return file;
}

/** A home with these Cursor versions, and a PATH folder whose Cursor names link to another tool's one binary. */
function lab(t, { versions = [], hijacked = true } = {}) {
  const home = tempDir(t, "temmo-cursor-install-");
  const root = path.join(home, ".local", "share", "cursor-agent", "versions");
  const trees = Object.fromEntries(versions.map((v) => {
    for (const name of ["cursor-agent", "node"]) script(path.join(root, v, name));
    return [v, path.join(root, v)];
  }));
  const bin = path.join(home, "bin");
  const other = script(path.join(home, "other-tool", "other-host"));
  mkdirSync(bin);
  if (hijacked) for (const name of ["agent", "cursor-agent"]) symlinkSync(other, path.join(bin, name));
  return { home, root, trees, bin, other, env: { HOME: home, PATH: bin } };
}

test("a hijacked cursor-agent resolves to the newest installed version", (t) => {
  const l = lab(t, { versions: ["2026.12.01-aaa", "2026.12.15-bbb"] });
  assert.deepEqual(cursorInstall({ env: l.env }), { tree: l.trees["2026.12.15-bbb"], problem: "" });
  assert.equal(toolSources({ harness: "cursor", root: l.home }, l.env).cursorTree, l.trees["2026.12.15-bbb"], "builders and schedules use it");
});

test("a real link on PATH wins over a newer version, also behind a hijacked name", (t) => {
  const l = lab(t, { versions: ["2026.12.01-aaa", "2026.12.15-bbb"] });
  const later = path.join(l.home, "later");
  mkdirSync(later);
  symlinkSync(path.join(l.trees["2026.12.01-aaa"], "cursor-agent"), path.join(later, "cursor-agent"));
  for (const PATH of [later, [l.bin, later].join(path.delimiter)]) assert.equal(cursorInstall({ env: { ...l.env, PATH } }).tree, l.trees["2026.12.01-aaa"], PATH);
});

test("a foreign binary with a node beside it is no install, and neither is a plain file in a bin folder", (t) => {
  const l = lab(t, { versions: ["2026.12.15-bbb"] });
  script(path.join(l.home, "other-tool", "node"));
  assert.equal(treeOf("cursor-agent", l.bin), "");
  assert.equal(cursorInstall({ env: l.env }).tree, l.trees["2026.12.15-bbb"]);
  const plain = path.join(l.home, "plain");
  for (const name of ["agent", "node"]) script(path.join(plain, name));
  assert.equal(cursorInstall({ env: { ...l.env, PATH: plain } }).tree, l.trees["2026.12.15-bbb"], "a bin folder is never uploaded");
});

test("the newest version is picked by date in every name format, skipping unfinished ones", (t) => {
  const l = lab(t, { versions: ["2026.9.30-fff", "2026.12.02-aaa", "2026.12.02-10-30-00-bbb", "nightly"] });
  for (const name of [".2026.12.30-ccc", "2026.12.31-ddd"]) mkdirSync(path.join(l.root, name));
  script(path.join(l.root, ".2026.12.29-eee", "cursor-agent"));
  script(path.join(l.root, ".2026.12.29-eee", "node"));
  const touch = (v, iso) => utimesSync(l.trees[v], new Date(iso), new Date(iso));
  touch("2026.9.30-fff", "2026-12-20T00:00:00Z");
  touch("2026.12.02-aaa", "2026-12-02T09:00:00Z");
  touch("2026.12.02-10-30-00-bbb", "2026-12-02T11:00:00Z");
  touch("nightly", "2026-11-01T00:00:00Z");
  const newest = () => path.basename(path.dirname(newestCursor(l.home)));
  assert.equal(newest(), "2026.12.02-10-30-00-bbb", "month 12 beats month 9; one day's builds go by mtime");
  touch("nightly", "2026-12-25T00:00:00Z");
  assert.equal(newest(), "nightly", "a name without a date goes by its mtime");
});

test("with no version installed the problem names the path, what it runs and the fix", (t) => {
  const l = lab(t);
  const { tree, problem } = cursorInstall({ env: l.env });
  assert.equal(tree, "");
  assert.ok(problem.startsWith(`cursor-agent on PATH belongs to something else: ${path.join(l.bin, "cursor-agent")} runs ${l.other}, not Cursor.`), problem);
  assert.match(problem, /Install the Cursor CLI .*TEMMO_CURSOR_TREE/);
  assert.equal(cursorInstall({ env: { HOME: l.home, PATH: "" } }).problem, "", "no name on PATH is no clash");
  assert.equal(foreignCursor(path.join(l.bin, "missing")), "");
});

test("TEMMO_CURSOR_TREE and TEMMO_CURSOR_BIN win over the lookup", (t) => {
  const l = lab(t, { versions: ["2026.12.01-aaa", "2026.12.15-bbb"] });
  assert.equal(cursorInstall({ env: { ...l.env, TEMMO_CURSOR_TREE: "/opt/tree" } }).tree, "/opt/tree");
  const bin = path.join(l.trees["2026.12.01-aaa"], "cursor-agent");
  assert.equal(cursorInstall({ env: { ...l.env, TEMMO_CURSOR_BIN: bin } }).tree, l.trees["2026.12.01-aaa"]);
  assert.deepEqual(cursorInstall({ env: { ...l.env, TEMMO_CURSOR_BIN: CURSOR } }), { tree: "", problem: "" });
});

test("setup, doctor, model lists and the start picker do not count another tool as Cursor", async (t) => {
  const l = lab(t);
  const cursor = HARNESSES.find((h) => h.peer === "cursor");
  assert.equal(installedHarness(cursor, l.env, defaultWhich), "");
  const agents = await checkHarnesses({ env: l.env, which: defaultWhich });
  assert.equal(agents.status, "warn");
  assert.match(agents.found, /cursor-agent on PATH belongs to something else/);
  assert.ok(!availableHarnesses({ peers: [] }, l.env).includes("cursor"));
  const asked = [];
  const run = async (file) => { asked.push(file); return ""; };
  await cursorModels(path.join(l.home, "state"), l.env, { run });
  assert.match((await askReflect("hi", { harness: "cursor", env: l.env })).detail, /belongs to something else/);
  assert.ok(!asked.some((file) => file.startsWith(l.bin)), "the other tool is never run");
  for (const name of ["cursor-agent", "node"]) script(path.join(l.root, "2026.12.15-bbb", name));
  assert.equal(installedHarness(cursor, l.env, defaultWhich), path.join(l.root, "2026.12.15-bbb", "cursor-agent"));
  assert.ok(availableHarnesses({ peers: [] }, l.env).includes("cursor"));
});

/** Opens a Cursor session with the adapter against the fake openshell; resolves the error, or null once open and closed. */
async function openSession(l, place) {
  const cwd = path.join(l.home, "repo");
  mkdirSync(cwd, { recursive: true });
  const env = {
    HOME: l.home, PATH: `${l.bin}${path.delimiter}${NODE_DIR}${path.delimiter}/usr/bin${path.delimiter}/bin`, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
    TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_SANDBOX_CURSOR_BIN: CURSOR, FAKE_CURSOR_LOG: path.join(l.home, "cursor.log"),
    FAKE_OPENSHELL_LOG: path.join(l.home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(l.home, "openshell.json"),
  };
  const adapter = cursorAdapter({ env });
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  try {
    const handle = await adapter.open({ project: "demo", cwd, place, permission: {}, env, home: l.home }, ctx);
    await handle.close();
    return null;
  } catch (error) {
    return error;
  } finally {
    await adapter.shutdown();
  }
}

test("a sandbox session uploads the real tree when the name on PATH is another tool's", async (t) => {
  const l = lab(t, { versions: ["2026.12.15-bbb"] });
  assert.equal(await openSession(l, "openshell"), null);
  const log = readFileSync(path.join(l.home, "openshell.log"), "utf8");
  assert.ok(log.includes(l.trees["2026.12.15-bbb"]), "the version folder is uploaded");
  assert.ok(!log.includes("other-tool"));
});

test("a session with no Cursor install says so before it creates a sandbox or runs the other tool", async (t) => {
  const l = lab(t);
  assert.match((await openSession(l, "openshell")).message, /cursor-agent on PATH belongs to something else/);
  assert.ok(!existsSync(path.join(l.home, "openshell.log")), "no openshell command ran");
  assert.match((await openSession(l, "folder")).message, /agent on PATH belongs to something else/);
});
