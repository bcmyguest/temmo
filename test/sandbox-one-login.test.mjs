// A sandbox receives only the login of the harness that runs in it, whatever other logins the host has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox, createCodexSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { sandboxRun } from "../runner/sandbox-run.mjs";
import { sessionSandbox } from "../lib/session-box.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURSOR = path.join(HERE, "helpers", "fake-cursor-agent.mjs");
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(CURSOR, 0o755);
chmodSync(OPENSHELL, 0o755);
// Where each login lives under a home, on the host and in a sandbox.
const LOGINS = {
  claude: ".claude/.credentials.json", codex: ".codex/auth.json", cursor: ".config/cursor/auth.json",
  opencode: ".local/share/opencode/auth.json", pi: ".pi/agent/auth.json",
};
const LAUNCH = { claude: ["claude", "-p", "x"], codex: ["codex", "exec", "x"], cursor: ["cursor-agent", "-p", "x"], opencode: ["opencode", "run", "x"] };
const SCRIPT = "#!/bin/sh\nexit 0\n";

// A host with a git repository, every harness installed and every harness logged in.
function lab(t, folder = "repo") {
  const home = tempDir(t, "temmo-one-login-");
  const repo = path.join(home, folder);
  const put = (rel, text, mode) => {
    const file = path.join(home, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, { mode });
    return file;
  };
  for (const [harness, rel] of Object.entries(LOGINS)) put(rel, `{"login":"${harness}"}\n`, 0o600);
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "init"]);
  const bin = put("bin/agent", SCRIPT, 0o755);
  put("cursor-tree/cursor-agent", SCRIPT, 0o755);
  put("codex-tree/bin/codex", SCRIPT, 0o755);
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_CURSOR_BIN: CURSOR, TEMMO_CURSOR_TREE: path.join(home, "cursor-tree"), TEMMO_CODEX_TREE: path.join(home, "codex-tree"),
    TEMMO_CLAUDE_BIN: bin, TEMMO_OPENCODE_BIN: bin, FAKE_SANDBOX_CURSOR_BIN: CURSOR,
    TEMMO_BUILDER_NODE: bin, TEMMO_BUILDER_NODE_MODULES: "none", TEMMO_BUILDER_GIT: "none", TEMMO_BUILDER_GIT_CORE: "none", TEMMO_BUILDER_ONCEBITTEN: "none",
    TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
  };
  return { home, repo, env };
}

// The harnesses whose login a sandbox holds, found by content anywhere under its root.
function loginsIn(l, name) {
  const root = path.join(l.home, "sandboxes", name);
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).flatMap((e) => {
    const file = path.join(e.parentPath, e.name);
    const harness = /^\{"login":"(\w+)"\}\n$/.exec(readFileSync(file, "utf8"))?.[1];
    if (!harness) return [];
    assert.equal(path.relative(path.join(root, "home"), file), LOGINS[harness]);
    assert.equal(statSync(file).mode & 0o077, 0, `${file} stays private`);
    return [harness];
  });
}

const openCursor = (l, extra = {}) => cursorAdapter({ env: l.env }).open({
  project: "demo", cwd: l.repo, place: "openshell", permissionMode: "full-access", permission: { force: true }, env: l.env, home: l.home, ...extra,
}, { emit() {}, log() {}, signal: new AbortController().signal });

for (const harness of Object.keys(LAUNCH)) {
  test(`a sandboxed ${harness} run gets the ${harness} login only`, async (t) => {
    const l = lab(t);
    const logs = [];
    const sink = { write() {} };
    await sandboxRun({ name: "tick", cwd: l.repo, command: LAUNCH[harness] }, { env: l.env, log: (line) => logs.push(line), stdout: sink, stderr: sink });
    const [name] = readdirSync(path.join(l.home, "sandboxes"));
    assert.deepEqual(loginsIn(l, name), [harness], logs.join("\n"));
  });
}

test("a Cursor team run's shared sandbox gets the Cursor login only", async (t) => {
  const l = lab(t);
  const handle = await openCursor(l, { patternRun: "run-1" });
  t.after(() => handle.close());
  assert.deepEqual(loginsIn(l, sessionSandbox({ harness: "cursor", project: "demo", patternRun: "run-1", cwd: l.repo })), ["cursor"]);
});

// A handoff starts another harness in the same folder; "-box-" folders name a sandbox of their own.
for (const folder of ["repo", "repo-box-0123abcd"]) {
  test(`harnesses started in turn in ${folder} each find their own login in their own sandbox`, async (t) => {
    const l = lab(t, folder);
    const nameOf = (harness) => sessionSandbox({ harness, project: "demo", cwd: l.repo });
    const cursor = await openCursor(l);
    t.after(() => cursor.close());
    for (const [harness, create] of [["claude", createClaudeSandbox], ["codex", createCodexSandbox]]) {
      const session = await create({ env: l.env }).open({ project: "demo", cwd: l.repo, home: l.home, log() {} });
      t.after(() => session.close(() => {}));
      assert.equal(session.name, nameOf(harness));
      assert.deepEqual(loginsIn(l, session.name), [harness]);
    }
    assert.deepEqual(loginsIn(l, nameOf("cursor")), ["cursor"]);
  });
}
