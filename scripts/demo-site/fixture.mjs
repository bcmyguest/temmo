// The demo workspace: two invented projects, eight threads across four harnesses, tasks, pull requests, a waiting question and approval.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startFakeNtfy } from "../../test/helpers/fake-ntfy.mjs";
import { fakeAgents, fakeGh, prUrl, pullRequests, writeTasks } from "./board.mjs";
import { createCheckouts } from "./checkouts.mjs";
import { writeCompared } from "./comparison.mjs";
import { menuAnswers } from "./menu.mjs";
import { CLOSED } from "./conversations.mjs";
import { AGENTS, APPROVAL, CHANNELS, QUESTION, THREADS } from "./script.mjs";

const PEERS = "claude,codex,cursor,opencode";
// Listed here, so the build runs no agent CLI of the machine it runs on.
const MODELS = { claude: ["opus-5-5", "sonnet-5-5", "haiku-5-5"], codex: ["gpt-5.5-codex", "gpt-5.5"], cursor: ["sonnet-5-5", "gpt-5.5-codex"], opencode: ["openai/gpt-5.5-codex", "anthropic/sonnet-5-5"] };
const DAY_MS = 24 * 60 * 60_000;

/** Starts the UI on the fake workspace under dir; returns its url and a close(). */
export async function demoFixture(dir) {
  const { createUi, installUi } = await import("../../web/server/ui.ts");
  const { loadProjects, sessionLabel } = await import("../../lib/config.ts");
  const { setFactoryOn } = await import("../../lib/factory-switch.ts");
  const { seenFile, threadSeen } = await import("../../lib/thread-seen.ts");
  const now = Date.now();
  const at = minutes => now - minutes * 60_000;
  const fake = await startFakeNtfy();
  fakeGh(dir, at);
  fakeAgents(dir);
  // The runner's socket is a plain file: it only has to exist for the app to offer the sandbox.
  const socket = join(dir, "runner.sock");
  writeFileSync(socket, "");
  const env = { PATH: join(dir, "bin") + ":" + process.env.PATH, HOME: dir, TEMMO_RUNNER_SOCKET: socket, XDG_CONFIG_HOME: join(dir, ".config"), XDG_DATA_HOME: join(dir, "data"), TEMMO_STATE_DIR: join(dir, "state") };
  const { roots, trees } = createCheckouts(dir);
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  const projectList = Object.entries(roots).map(([project, root]) => ({ root, project, url: fake.url, peers: PEERS }));
  // One closed project, so Settings lists it; no page opens it.
  const closed = { root: join(dir, CLOSED), project: CLOSED, url: fake.url, peers: PEERS, closed: true };
  mkdirSync(closed.root);
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([...projectList, closed]));
  // Auto-merge is on, so an approved pull request with green checks can land.
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ startDefault: "claude:opus-5-5", startPlace: "openshell", autoMerge: true }));
  const projects = loadProjects(env, { host: "operator" });
  for (const cfg of projects) setFactoryOn(cfg, true);

  const address = Object.fromEntries(Object.entries(AGENTS).map(([key, agent]) => [key, agent.peer + "#" + sessionLabel(agent.session)]));
  await registerAgents({ projects, trees, address, now });
  await writeCompared({ cfg: projects.find(item => item.project === AGENTS.noteFirst.project), trees, address, at });
  await postScript({ fake, address, at, sessionLabel });
  const docs = await writeTasks({ env, address, trees, at });
  const prFlow = await pullRequests({ docs, trees });

  const threads = THREADS.map(({ id, title, agents, pr }) => {
    const { project, tree } = AGENTS[agents[0]];
    const { path, branch } = trees[tree];
    const newest = Math.min(...agents.map(key => AGENTS[key].steps.at(-1)[0]));
    const prs = pr ? [{ number: pr[0], url: prUrl(project, pr[0]), head: branch, base: "main", state: pr[1] }] : [];
    return { id, project, title, sessions: agents.map(key => address[key]), leadSession: address[agents[0]], status: "active", branch, worktree: path, prs,
      createdAt: at(AGENTS[agents[0]].steps[0][0] + 1), updatedAt: at(newest) };
  });
  // The operator has read every thread but the ones marked unread.
  for (const { id, agents, unread } of THREADS) {
    const { project } = AGENTS[agents[0]];
    if (!unread) threadSeen(seenFile(projects.find(item => item.project === project).stateDir, project)).mark("operator", id, now);
  }

  const ui = installUi(createUi({ projects, env, models: async () => MODELS, hasDraft: async () => false, threadClient: () => memoryThreads(threads),
    control: async () => ({ status: "requested" }), runner: idleRunner, prFlow, projectsNow: () => loadProjects(env, { host: "operator" }) }));
  const next = createRequire(import.meta.url)("next");
  const app = next({ dir: fileURLToPath(new URL("../../web", import.meta.url)), dev: false, hostname: "127.0.0.1" });
  await app.prepare();
  const server = createServer(app.getRequestHandler()).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`, recordedAt: now, answers: menuAnswers(at),
    sessions: Object.entries(AGENTS).map(([key, { project }]) => ({ project, address: address[key], thread: THREADS.find(({ agents }) => agents.includes(key)).id })),
    tasks: Object.entries(docs).flatMap(([project, doc]) => doc.tasks.map(({ id }) => ({ project, id }))),
    async close() {
      server.closeAllConnections();
      server.close();
      await ui.close();
      await app.close();
      await fake.close();
    },
  };
}

/** The session runner, up and with nothing to do; it answers every request with an empty body. */
function idleRunner() {
  const answer = async () => ({ status: 200, body: {} });
  return new Proxy({ queuedStarts: async () => ({ status: 200, body: { starts: [] } }) }, { get: (target, name) => target[name] ?? (name === "then" ? undefined : answer) });
}

/** Writes each agent's session record, and a running job for the ones at work, so they read as working however long the demo stays open. */
async function registerAgents({ projects, trees, address, now }) {
  const { processStart } = await import("../../lib/process.ts");
  const { writeState } = await import("../../lib/state.ts");
  const pidStart = processStart(process.pid);
  for (const [key, { project, peer, session, tree, fields, parent, working }] of Object.entries(AGENTS)) {
    const registry = join(projects.find(item => item.project === project).stateDir, project, "registry");
    writeState(join(registry, address[key] + ".json"), { id: address[key], sessionId: session, harness: peer, seenAt: now, cwd: trees[tree].path, ...fields,
      ...(parent ? { parent: address[parent] } : {}), pid: process.pid, pidStart });
    if (working) writeState(join(registry, `${address[key]}.job-${randomUUID()}.json`), { pid: process.pid, start: pidStart });
  }
}

/** Turns the script into bus events, oldest first, each stamped with the time it happened. */
async function postScript({ fake, address, at, sessionLabel }) {
  const { activityTopic, broadcastTopic, inboxTopic, receiptsTopic } = await import("../../lib/config.ts");
  const { buildActivity } = await import("../../lib/activity.ts");
  const { receiptMessages } = await import("../../lib/receipts.ts");
  const posts = [];
  for (const [key, { project, peer, session: id, steps }] of Object.entries(AGENTS)) {
    const session = sessionLabel(id);
    const says = (minutes, event) => posts.push({ minutes, topic: activityTopic(project), message: buildActivity({ project, peer, session }, peer, event, new Date(at(minutes)).toISOString()).message });
    const step = (minutes, tool, input, output) => says(minutes, { type: "tool_result", tool, callId: `${key}-${minutes}`, input: JSON.stringify(input), output });
    const direct = (minutes, fields, read) => posts.push({ minutes, topic: inboxTopic(project, peer), read,
      message: JSON.stringify({ v: 1, kind: "msg", operatorThread: true, ts: new Date(at(minutes)).toISOString(), ...fields }) });
    for (const [minutes, kind, a, b, c] of steps) {
      switch (kind) {
        case "ask": direct(minutes, { from: "operator", to: peer, toSession: session, body: a }, { peer, project, session }); break;
        case "reply": direct(minutes, { from: peer, session, to: "operator", body: a }); break;
        case "text": says(minutes, { type: "text", output: a }); break;
        case "stop": says(minutes, { type: "stop" }); break;
        case "read": step(minutes, "Read", { file_path: a }, b); break;
        case "edit": step(minutes, "Edit", { file_path: a, old_string: b, new_string: c }, "Edited " + a); break;
        case "write": step(minutes, "Write", { file_path: a, content: b }, "Wrote " + a); break;
        case "run": step(minutes, "Bash", { command: a }, b); break;
        case "tell": step(minutes, "send_to_peer", { to: AGENTS[a].fields.identityName, message: b }, "Sent to " + AGENTS[a].fields.identityName); break;
        default: throw new Error(`${key}: unknown step ${kind}`);
      }
    }
  }
  const asks = [[APPROVAL, { tool: APPROVAL.tool, summary: APPROVAL.summary, expiresAt: at(0) + 30 * DAY_MS }],
    [QUESTION, { tool: "ask_question", summary: QUESTION.body, expiresAt: 0, questions: [{ question: QUESTION.body, header: "", multiSelect: false, options: QUESTION.options.map(label => ({ label })) }] }]];
  for (const [{ agent, minutes, id }, fields] of asks) {
    const { project, peer, session } = AGENTS[agent];
    posts.push({ minutes, topic: broadcastTopic(project), message: JSON.stringify({ v: 1, kind: "approval", from: peer, session: sessionLabel(session), harness: peer, id, ...fields }) });
  }
  for (const { project, posts: list } of CHANNELS) {
    for (const [minutes, by, body, milestone] of list) {
      const sender = by === "operator" ? { from: by } : { from: AGENTS[by].peer, session: sessionLabel(AGENTS[by].session) };
      posts.push({ minutes, topic: broadcastTopic(project), message: JSON.stringify({ v: 1, kind: "msg", ...sender, to: "all", body, ts: new Date(at(minutes)).toISOString(), ...(milestone ? { progress: true } : {}) }) });
    }
  }
  for (const { minutes, topic, message, read } of posts.sort((a, b) => b.minutes - a.minutes)) {
    const event = fake.inject(topic, message);
    event.time = Math.floor(at(minutes) / 1000);
    if (!read) continue;
    for (const receipt of receiptMessages(read, [event.id], new Date(at(minutes)).toISOString())) fake.inject(receiptsTopic(read.project), receipt).time = event.time;
  }
}

/** Thread store held in memory: the fixture's threads, read-only, each listed only in its own project. */
function memoryThreads(list) {
  const find = id => {
    const item = list.find(thread => thread.id === id);
    if (!item) throw Object.assign(new Error("Unknown thread"), { status: 404 });
    return item;
  };
  return {
    list: async project => list.filter(thread => thread.project === project), sync: async () => ({}), get: async id => find(id), update: async id => find(id),
    create: async () => { throw Object.assign(new Error("The demo starts no thread"), { status: 409 }); },
    moveSession: async id => find(id), attachPr: async id => find(id), detachPr: async id => find(id),
    channel: async id => {
      const item = find(id);
      return { thread: { id: item.id, project: item.project, title: item.title, leadSession: item.leadSession }, sessions: item.sessions.map(session => ({ session, member: true, listening: null })) };
    },
    setListening: async (id, session, on) => ({ thread: id, session, listening: on }),
    messages: async () => ({ events: [], more: false }),
    listeners: async () => [],
  };
}
