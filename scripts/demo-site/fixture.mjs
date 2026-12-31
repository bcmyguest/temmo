// The demo workspace: one invented project with three threads, a lead chat with an edit and a command, one waiting approval and tasks.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startFakeNtfy } from "../../test/helpers/fake-ntfy.mjs";
import { fixtureModels } from "../../tools/smoke-ui.mjs";

export const PROJECT = "harbor-web";
const LEAD = "a1f0c3d2e4b5968a";
const CHILD = "b2e1d4c3f5a6978b";
const SETTINGS = "c3d2e5f4a6b7089c";
const APPROVAL_ID = "3c4d5e6f7a8b";

/** Starts the UI on the fake workspace under dir; returns its url and a close(). */
export async function demoFixture(dir) {
  const { createUi, installUi } = await import("../../web/server/ui.ts");
  const { activityTopic, broadcastTopic, loadProjects, sessionLabel } = await import("../../lib/config.ts");
  const { addTask, taskStoreFile, writeStore } = await import("../../lib/tasks.ts");
  const { buildActivity } = await import("../../lib/activity.ts");
  const { writeState } = await import("../../lib/state.ts");
  const { processStart } = await import("../../lib/process.ts");
  const fake = await startFakeNtfy();
  const env = { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config"), XDG_DATA_HOME: join(dir, "data"), TEMMO_STATE_DIR: join(dir, "state") };
  const root = join(dir, PROJECT);
  mkdirSync(join(root, "src"), { recursive: true });
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "retry-cap", title: "Cap webhook retries at five tries", priority: "P1" });
  addTask(doc, { id: "checkout-copy", title: "Write the checkout error copy", priority: "P2" });
  addTask(doc, { id: "legacy-banner", title: "Remove the legacy banner", priority: "P3", status: "decided" });
  addTask(doc, { id: "payments-doc", title: "Document the payments webhook", priority: "P2", status: "done" });
  writeStore(taskStoreFile(PROJECT, env), doc);
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([{ root, project: PROJECT, url: fake.url, peers: "claude,codex" }]));
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ startPlace: "folder" }));
  const projects = loadProjects(env, { host: "operator" });
  const cfg = projects.find(item => item.project === PROJECT);
  const registry = join(cfg.stateDir, PROJECT, "registry");
  const live = { pid: process.pid, pidStart: processStart(process.pid) };
  const now = Date.now();
  const worktree = name => { const path = join(root, ".claude", "worktrees", name); mkdirSync(path, { recursive: true }); return path; };
  const register = (peer, sessionId, fields) => {
    const id = peer + "#" + sessionLabel(sessionId);
    writeState(join(registry, id + ".json"), { id, sessionId, harness: peer, seenAt: now, ...fields });
    return id;
  };
  const lead = register("claude", LEAD, { cwd: worktree("checkout-retry"), model: "opus-5-5", identityName: "Checkout lead", ...live });
  const child = register("codex", CHILD, { cwd: worktree("checkout-retry"), model: "gpt-5.5-codex", name: "Check error copy", parent: lead, ...live });
  const settings = register("claude", SETTINGS, { cwd: worktree("settings-polish"), model: "sonnet-5", identityName: "Settings", ...live });
  const say = (address, event, at = now) => {
    const [peer, session] = address.split("#");
    return fake.inject(activityTopic(PROJECT), buildActivity({ project: PROJECT, peer, session }, peer, event, new Date(at).toISOString()).message);
  };
  const tool = (address, name, callId, input, output, at) => say(address, { type: "tool_result", tool: name, callId, input, output }, at);
  say(lead, { type: "prompt", input: "Retry failed webhook deliveries with exponential backoff, cap at five tries, and keep the original error in the log." }, now - 240_000);
  say(lead, { type: "text", output: "I will change the retry loop in `src/webhook.ts`, then run its tests." }, now - 230_000);
  tool(lead, "Edit", "e1", { file_path: "src/webhook.ts", old_string: "const wait = 1000;\nretry(wait);", new_string: "const wait = 1000 * 2 ** attempt;\nif (attempt >= 5) throw error;\nretry(wait);" }, "Edited src/webhook.ts", now - 220_000);
  tool(lead, "Bash", "c1", { command: "npm test -- webhook" }, "12 passed, 0 failed", now - 210_000);
  say(child, { type: "prompt", input: "Check the error copy on the checkout page." }, now - 200_000);
  say(child, { type: "text", output: "The copy is clear. One label says Retry, which should say Try again." }, now - 190_000);
  say(lead, { type: "text", output: "Retries now back off and stop after **5 tries**. All 12 webhook tests pass." }, now - 120_000);
  say(lead, { type: "stop" }, now - 110_000);
  // The approval waits in the broadcast topic until the operator answers it.
  fake.inject(broadcastTopic(PROJECT), JSON.stringify({ v: 1, kind: "approval", from: "claude", session: sessionLabel(LEAD), harness: "claude",
    id: APPROVAL_ID, tool: "Bash", summary: "git push -u origin checkout-retry", expiresAt: now + 600_000 }));
  const thread = (id, title, sessions, extra = {}) => ({ id, project: PROJECT, title, sessions, leadSession: sessions[0], status: "active",
    createdAt: now - 7200_000, updatedAt: now - 60_000, ...extra });
  const threads = [
    thread("th_00000000000000a1", "Checkout retry backoff", [lead, child], { branch: "feat/checkout-retry", worktree: worktree("checkout-retry"), updatedAt: now - 5000 }),
    thread("th_00000000000000a2", "Settings page polish", [settings], { branch: "fix/settings-polish", updatedAt: now - 3600_000 }),
    thread("th_00000000000000a3", "Onboarding copy", [settings], { updatedAt: now - 3 * 3600_000 }),
  ];
  const ui = installUi(createUi({ projects, env, models: fixtureModels, hasDraft: async () => false, threadClient: () => memoryThreads(threads),
    control: async () => ({ status: "requested" }), projectsNow: () => loadProjects(env, { host: "operator" }) }));
  const next = createRequire(import.meta.url)("next");
  const app = next({ dir: fileURLToPath(new URL("../../web", import.meta.url)), dev: false, hostname: "127.0.0.1" });
  await app.prepare();
  const server = createServer(app.getRequestHandler()).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`, root, recordedAt: now,
    async close() {
      server.closeAllConnections();
      server.close();
      await ui.close();
      await app.close();
      await fake.close();
    },
  };
}

/** Thread store held in memory: the fixture's threads, read-only. */
function memoryThreads(list) {
  const find = id => list.find(item => item.id === id) || list[0];
  return {
    list: async () => list, sync: async () => ({}), get: async id => find(id), create: async () => list[0], update: async id => find(id),
    moveSession: async id => find(id), attachPr: async id => find(id), detachPr: async id => find(id),
    channel: async id => {
      const item = find(id);
      return { thread: { id: item.id, project: item.project, title: item.title, leadSession: item.leadSession || null },
        sessions: (item.sessions || []).map(session => ({ session, member: true, listening: null })) };
    },
    setListening: async (id, session, on) => ({ thread: id, session, listening: on }),
    messages: async id => ({ events: find(id)?.events || [], more: false }),
    listeners: async () => [],
  };
}
