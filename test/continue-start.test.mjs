// A continue whose new session opens late or waited in the start queue: it leaves no session nobody waits for, and the
// session that opens joins the old one's thread.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeState } from "../lib/state.ts";
import { listOwned, readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { lab, until } from "./helpers/sandbox-lab.mjs";
import { startClock } from "./helpers/runner-ctx.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";
import { loadConfig } from "../lib/config.ts";
import { projectThreads } from "../web/server/threads.ts";

const OLD = "claude#00000000000000aa", NEXT = "claude#00000000000000bb";

test("a continue gets four start timeouts, and one that runs out of them leaves no session", async (t) => {
  const clock = startClock();
  const waits = [];
  const { cfg, runner } = await lab(t, { startTimer: (ms, signal) => { waits.push(ms); return clock.startTimer(ms, signal); } });
  const start = (extra = {}) => runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false, ...extra });
  const { session } = await start();
  await until(() => readOwned(cfg, session.split("#")[1])?.saved, "the saved work");
  clock.hold()();
  await assert.rejects(start({ continue: session }), { status: 504 });
  assert.equal(waits[1], waits[0] * 4);
  await runner.stop();
  assert.deepEqual(listOwned(cfg).filter((r) => r.address !== session && r.status !== "ended"), []);
});

test("a continued session joins the old one's thread once, and a child stays with its parent", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator", TEMMO_PEERS: "claude", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = loadConfig(env);
  const own = (address, extra) => writeOwned(cfg, { label: address.split("#")[1], address, harness: "claude", nativeId: address, project: cfg.project, status: "idle", run: null, approvals: [], ...extra });
  const thread = { id: "th_00000000000000a1", project: cfg.project, title: "Parser", sessions: [OLD], leadSession: OLD, status: "active", worktree: "", createdAt: 1, updatedAt: 1 };
  const other = { ...thread, id: "th_00000000000000a2", title: "Other", sessions: [], leadSession: "" };
  // Each sync ends with a refresh, which reads the listeners.
  let syncs = 0;
  const sent = [];
  const client = {
    list: async () => structuredClone([thread, other]), listeners: async () => { syncs++; return null; }, sync: async ({ sessions }) => { sent.push(...sessions.map((s) => s.address)); }, update: async (_id, fields) => Object.assign(thread, fields),
    moveSession: async (id, session) => { for (const item of [thread, other]) item.sessions = [...item.sessions.filter((s) => s !== session), ...(item.id === id ? [session] : [])]; },
  };
  const threads = projectThreads(cfg, { env, client, delayMs: 1 });
  t.after(() => threads.close());
  await threads.refresh();
  own(OLD);
  own(NEXT, { continues: OLD, status: "starting" });
  writeState(join(cfg.stateDir, cfg.project, "registry", `${NEXT}.json`), { id: NEXT, sessionId: "next", cwd: "/tmp", harness: "claude", event: "owned", seenAt: Date.now() });
  own("claude#00000000000000cc", { continues: OLD, parent: "claude#00000000000000dd" });
  syncs = 0;
  threads.sync();
  await until(() => syncs, "the first sync");
  assert.deepEqual(thread.sessions, [OLD], "one still opening joins nothing");
  assert.ok(!sent.includes(NEXT), "and gets no thread of its own");
  own(NEXT, { continues: OLD });
  syncs = 0;
  threads.sync();
  await until(() => syncs, "the sync after it opened");
  assert.deepEqual(thread.sessions, [OLD, NEXT]);
  assert.equal(thread.leadSession, NEXT);

  await client.moveSession(other.id, NEXT);
  syncs = 0;
  threads.sync();
  await until(() => syncs, "the next sync");
  assert.deepEqual([thread.sessions, other.sessions], [[OLD], [NEXT]], "a move by a person stands");
});
