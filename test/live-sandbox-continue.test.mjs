// The kill test against a real OpenShell: a throwaway sandbox dies mid-turn, and a new session continues its saved work in
// another one. A fake agent, no model calls. It creates and deletes only sandboxes of its own project name, and respects
// the machine's sandbox cap. Run it with TEMMO_LIVE_SANDBOX_CONTINUE=1.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { execArgv, maxSandboxes, runTool, sandboxCapRefusal, TOOLS } from "../lib/sandbox.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { git, until } from "./helpers/sandbox-lab.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const LONG_MS = 300_000;
// A tracked edit, a deletion, an untracked binary file and a file in a new folder; the agent's own index holds the edit.
const EDITS = "echo changed >> edited.txt; git add edited.txt; echo more >> edited.txt; rm deleted.txt; head -c 65536 /dev/urandom > 'new bytes.bin'; mkdir -p dir; echo work > dir/loose.txt";
const SUMS = "find . -path ./.git -prune -o -type f -print | LC_ALL=C sort | while read -r f; do sha256sum \"$f\"; done";

test("a session killed mid-turn with its sandbox continues in a new one", { skip: process.env.TEMMO_LIVE_SANDBOX_CONTINUE !== "1", timeout: 900_000 }, async (t) => {
  assert.equal(await sandboxCapRefusal({ openshell: "openshell", env: process.env }), "", "a free sandbox slot");
  const project = `killtest-${randomBytes(3).toString("hex")}`;
  const home = tempDir(t, "temmo-live-continue-");
  const root = path.join(home, project);
  // A scratch home, so no login of the operator's reaches the sandbox; only the openshell CLI sees the real one.
  const OPENSHELL = path.join(home, "openshell");
  writeFileSync(OPENSHELL, `#!/bin/sh\nHOME='${process.env.HOME}' XDG_CONFIG_HOME='${process.env.XDG_CONFIG_HOME || path.join(process.env.HOME, ".config")}' exec openshell "$@"\n`, { mode: 0o755 });
  const config = path.join(home, ".config", "temmo");
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project }]));
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ maxSandboxes: maxSandboxes(process.env) }));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: OPENSHELL, TEMMO_PROJECT: project, TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
  };
  mkdirSync(root);
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  for (const file of ["edited.txt", "deleted.txt", "kept.txt"]) writeFileSync(path.join(root, file), `${file}\n`);
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "init");
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  env.TEMMO_URL = fake.url;
  writeFileSync(path.join(home, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  env.TEMMO_CLAUDE_BIN = path.join(home, "claude");

  const boxes = [];
  const sandbox = createClaudeSandbox({ env });
  const inBox = (box, script) => runTool(OPENSHELL, execArgv({ openshell: OPENSHELL, sandbox: box.name, command: ["sh", "-c", `export GIT_EXEC_PATH=${TOOLS}/git-core LD_LIBRARY_PATH=${TOOLS}/lib PATH=${TOOLS}/bin:$PATH; cd ${box.workdir}; ${script}`] }).slice(1), { env, timeoutMs: 60_000 });
  // The scratch home, with the wrapper in it, is gone by now: call openshell itself. Only these two names are deleted.
  t.after(async () => {
    for (const { box } of boxes) await runTool("openshell", ["sandbox", "delete", box.name], { env: process.env, timeoutMs: 60_000 });
    const left = (await runTool("openshell", ["sandbox", "list"], { env: process.env })).stdout.split("\n").filter((line) => boxes.some(({ box }) => line.startsWith(`${box.name} `) && !line.includes("Deleting")));
    assert.deepEqual(left, [], "the throwaway sandboxes are deleted");
  });
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "openshell"] } });
  const open = claude.open.bind(claude);
  claude.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    const box = await sandbox.open({ project: options.project, cwd: options.cwd, home, log: ctx.log });
    boxes.push({ box, handle });
    return { ...handle, syncBack: (opts) => box.syncBack(ctx.log, opts), close: () => handle.close() };
  };
  const cfg = loadConfig(env, { cwd: root });
  const runner = createRunner({ projects: [{ ...cfg, root }], adapters: new Map([["codex", createFakeAdapter({ harness: "codex" })], ["claude", claude]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: LONG_MS });
  await runner.boot();
  t.after(() => runner.stop());

  const child = (prompt, extra = {}) => ({ project, harness: "claude", prompt, place: "folder", managed: true, parent, spawn: true, system: false, ...extra });
  const parent = (await runner.start({ project, harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start(child("first turn"));
  const record = () => readOwned(cfg, session.split("#")[1]);
  await until(() => record()?.saved && runner.get(session).status === "idle", "the first save", LONG_MS);
  const first = record().saved.at;
  const edit = await inBox(boxes[0].box, EDITS);
  assert.equal(edit.code, 0, edit.stderr);
  const state = "git status --porcelain; git rev-parse HEAD; git write-tree; git for-each-ref; find .git -type f | wc -l";
  const before = (await inBox(boxes[0].box, state)).stdout;
  await runner.send(session, { text: "second turn" });
  await until(() => record().saved.at > first && runner.get(session).status === "idle", "the second save", LONG_MS);
  assert.equal(record().saveFailed, undefined);
  assert.equal(record().saved.files, 4);
  assert.equal((await inBox(boxes[0].box, state)).stdout, before, "the save left the clone's status, HEAD, index and refs alone");
  const sums = (await inBox(boxes[0].box, SUMS)).stdout;
  assert.equal(sums.trim().split("\n").length, 4, sums);

  await runner.send(session, { text: "hang" });
  await until(() => runner.get(session).status === "running", "the third turn", LONG_MS);
  assert.equal((await runTool(OPENSHELL, ["sandbox", "delete", boxes[0].box.name], { env, timeoutMs: 60_000 })).code, 0);
  boxes[0].handle.crash("the sandbox died");
  await until(() => record().saveFailed, "the failed save", LONG_MS);
  t.diagnostic(`killed ${boxes[0].box.name}: ${record().saveFailed.reason}`);

  const next = await runner.start(child("finish it", { continue: session }));
  t.diagnostic(`continued ${session} as ${next.session} in ${boxes[1].box.name}`);
  assert.notEqual(boxes[1].box.name, boxes[0].box.name);
  assert.equal((await inBox(boxes[1].box, SUMS)).stdout, sums, "every file has the same bytes, and the deleted one is gone");
  t.diagnostic(`same files in both sandboxes:\n${sums}`);
});
