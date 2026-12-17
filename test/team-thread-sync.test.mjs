// The UI server's thread sync names a run's thread after the run's store task (docs/threads.md "Naming").
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectThreads } from "../web/server/threads.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LABEL = "00000000000000a1";
const ADDRESS = `claude#${LABEL}`;

function client(syncs) {
  return {
    list: async () => [],
    get: async () => { throw Object.assign(new Error("Unknown thread"), { status: 404 }); },
    sync: async (input) => { syncs.push(input.sessions); return { assigned: [], created: 0 }; },
  };
}

async function synced(t, { runs, tasks }) {
  const cfg = { project: "demo", stateDir: tempDir(t, "temmo-team-thread-sync-"), peers: [] };
  writeOwned(cfg, { label: LABEL, address: ADDRESS, cwd: "/repo/demo", patternRun: "r2" });
  const syncs = [];
  const threads = projectThreads(cfg, { env: { HOME: cfg.stateDir }, client: client(syncs), delayMs: 0, runs: () => runs, tasks: () => tasks });
  threads.sync();
  const deadline = Date.now() + 5000;
  while (!syncs.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return syncs[0]?.find((session) => session.address === ADDRESS);
}

const lane = {
  id: "r2", pattern: "feature", status: "running", task: "Build one task from the store, have it reviewed",
  definition: { roles: [{ id: "engineer" }] }, sessions: { engineer: ADDRESS },
};

test("a factory lane's thread takes the title of the store task its session owns", async (t) => {
  const session = await synced(t, { runs: [lane], tasks: [{ id: "a", title: "Title team threads from their task", owner: ADDRESS, status: "building" }] });
  assert.equal(session?.runTitle, "Title team threads from their task");
});

test("with no store task the run's task text names it, and a run without a definition still syncs", async (t) => {
  assert.equal((await synced(t, { runs: [lane], tasks: [] }))?.runTitle, "Build one task from the store, have it reviewed");
  const bare = { id: "r2", pattern: "feature", status: "running", task: "Bare run" };
  assert.equal((await synced(t, { runs: [bare], tasks: [] }))?.runTitle, "Bare run");
});
