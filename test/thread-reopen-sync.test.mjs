// The UI server's sync brings back a thread that closed by itself when one of its sessions works again (docs/threads.md "Closing").
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { projectThreads } from "../web/server/threads.ts";
import { tempDir } from "./helpers/tmp.mjs";

const CLOSED_AT = 1_800_000_000_000;

/** The thread ids one sync brings back, for a closed thread whose session last did `event` at `seenAt`. */
async function reopened(t, { event, seenAt, closedReason = "merged" }) {
  const stateDir = tempDir(t, "temmo-thread-reopen-");
  const registry = join(stateDir, "demo", "registry");
  mkdirSync(registry, { recursive: true });
  const id = `claude#${sessionLabel("s-1")}`;
  writeFileSync(join(registry, `${id}.json`), JSON.stringify({ id, sessionId: "s-1", cwd: "/repo/demo", harness: "claude", event, seenAt }));
  const thread = { id: "th_0000000000000001", project: "demo", title: "Fix the login", status: "archived", closedReason, worktree: "/repo/demo", sessions: [id], prs: [], createdAt: 1, updatedAt: CLOSED_AT };
  const updates = [];
  let lists = 0, synced;
  const done = new Promise(resolve => { synced = resolve; });
  const client = {
    // The sync lists again when it is done.
    list: async () => { if (++lists === 2) synced(); return [thread]; },
    update: async (thread, fields) => { updates.push([thread, fields.status]); },
    sync: async () => ({ assigned: [], created: 0 }),
  };
  const threads = projectThreads({ project: "demo", stateDir, peers: [] }, { env: { HOME: stateDir }, client, delayMs: 0 });
  t.after(() => threads.close());
  await threads.refresh();
  // The debounce timer is unref'd, so hold the process open until the sync lists.
  const hold = setInterval(() => {}, 1000);
  threads.sync();
  await done;
  clearInterval(hold);
  return updates;
}

test("a prompt after the close brings the thread back", async (t) => {
  assert.deepEqual(await reopened(t, { event: "UserPromptSubmit", seenAt: CLOSED_AT + 1 }), [["th_0000000000000001", "active"]]);
});

test("a session that ends after the close, or worked before it, leaves the thread closed", async (t) => {
  assert.deepEqual(await reopened(t, { event: "SessionEnd", seenAt: CLOSED_AT + 1 }), []);
  assert.deepEqual(await reopened(t, { event: "Stop", seenAt: CLOSED_AT - 1 }), []);
});

test("a thread the operator archived stays archived", async (t) => {
  assert.deepEqual(await reopened(t, { event: "UserPromptSubmit", seenAt: CLOSED_AT + 1, closedReason: null }), []);
});
