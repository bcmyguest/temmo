// The UI server closes a merged thread on its timer (docs/threads.md "Closing"): its own project data, a fake gh, a recorded store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const PASS_MS = 5 * 60_000;
const ID = "th_0000000000000001";
const FOUND = { number: 7, url: "https://example.invalid/pull/7", state: "MERGED", isDraft: false, headRefName: "fix/login", baseRefName: "main", isCrossRepository: false, mergedAt: null };

/** A UI server over one merged thread; `pass` runs its closing timer once. */
async function server(t, defaults, mergedAt = Date.now() + 60_000) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "temmo-closing-root-"), xdg = tempDir(t, "temmo-closing-xdg-"), bin = tempDir(t, "temmo-closing-bin-");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  execFileSync("git", ["init", "-q", root]);
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("worktree", "add", "-q", "-b", "fix/login", join(root, ".claude", "worktrees", "login"));
  mkdirSync(join(xdg, "temmo"), { recursive: true });
  writeFileSync(join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  writeFileSync(join(xdg, "temmo", "defaults.json"), JSON.stringify(defaults));
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(JSON.stringify([{ ...FOUND, mergedAt: new Date(mergedAt).toISOString() }]))});\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = bin + delimiter + path;
  t.after(() => { process.env.PATH = path; });

  const updates = [];
  const thread = { id: ID, project: "demo", title: "Fix the login", worktree: join(root, ".claude", "worktrees", "login"), branch: "", status: "active", sessions: [], prs: [], createdAt: 1, updatedAt: 1 };
  const store = {
    list: async () => [thread], get: async () => thread, sync: async () => ({ assigned: [], created: 0 }), create: async () => thread, moveSession: async () => thread, detachPr: async () => thread,
    attachPr: async (id, { found, ...pr }) => Object.assign(thread, { prs: [{ id: 1, position: 0, ...pr }] }),
    update: async (id, fields) => { updates.push([id, fields]); return Object.assign(thread, fields); },
  };
  const timers = [];
  const real = globalThis.setInterval;
  t.mock.method(globalThis, "setInterval", (run, ms, ...rest) => { if (ms === PASS_MS) timers.push(run); return real(run, ms, ...rest); });
  const env = { ...peerEnv(fake, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  const ui = createUi({ cfg: loadConfig(env), env, threadClient: () => store });
  t.after(() => ui.close());
  await ui.handle(new Request("http://127.0.0.1:8787/api/thread", { method: "POST", headers: { Origin: "http://127.0.0.1:8787", "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }) }), "thread");
  ui.warmSearch();
  return { updates, thread, pass: () => Promise.all(timers.map(run => run())) };
}

test("a thread whose pull request merged is archived as merged", async (t) => {
  const ui = await server(t, { archiveIdleSweep: true });
  await ui.pass();
  assert.deepEqual(ui.updates, [[ID, { status: "archived", closedReason: "merged" }]]);
  assert.equal(ui.thread.prs[0].state, "merged");
});

test("nothing closes while the sweep setting is off", async (t) => {
  const ui = await server(t, {});
  await ui.pass();
  assert.deepEqual(ui.updates, []);
});

test("a merge from before the server first started stays open", async (t) => {
  const ui = await server(t, { archiveIdleSweep: true }, Date.now() - 60_000);
  await ui.pass();
  assert.equal(ui.thread.prs[0].state, "merged");
  assert.deepEqual(ui.updates, []);
});
