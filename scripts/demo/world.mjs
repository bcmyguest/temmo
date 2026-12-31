/**
 * The demo's machine: an invented project in a real git repo, the real UI server, and stand-ins for what lies outside
 * Temmo's UI: the session runner, the agents' CLIs, the OpenShell CLI (test/helpers/fake-openshell-forward.mjs) and GitHub.
 * The stand-in runner writes the session records, commits, saved refs and bus messages the real one writes, so every
 * card, diff, check result and review on screen is computed by the app. Import it only after record.mjs scrubbed the env.
 */
import { EventType } from "@ag-ui/core";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { saveCheckCommands } from "../../lib/attempt-checks.ts";
import { readComparison } from "../../lib/comparison.ts";
import { loadConfig, loadProjects, sessionLabel } from "../../lib/config.ts";
import { dayOf, writeFactoryPlan } from "../../lib/factory-plan.ts";
import { setFactoryState } from "../../lib/factory-switch.ts";
import { claimInbox, sendMessage } from "../../lib/messaging.ts";
import { proposePreview } from "../../lib/previews.ts";
import { processStart } from "../../lib/process.ts";
import { sessionSandbox } from "../../lib/session-box.ts";
import { worktreeNames } from "../../lib/sessions/launch.ts";
import { recordSession, setIdentity, writeOwned } from "../../lib/sessions/registry.ts";
import { appendTurnUsage, turnRecords } from "../../lib/turn-usage.ts";
import { publishEvent } from "../../runner/publish.ts";
import { createUi } from "../../web/server/ui.ts";
import { startFakeNtfy } from "../../test/helpers/fake-ntfy.mjs";
import { ATTEMPTS, CHECKS, FACTORY, MODELS, PREVIEW, PR_URL, PROJECT, REVIEW } from "./story.mjs";

const FAKE_OPENSHELL = fileURLToPath(new URL("../../test/helpers/fake-openshell-forward.mjs", import.meta.url));
const CHANGES = fileURLToPath(new URL("fleet-map", import.meta.url));
const AUTHOR = ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid"];
const OK = { status: 200, body: {} };
const LETTERS = "ABC";
// Next sets NODE_ENV=production in this process; a sandbox does not have it, and npm would leave out the build tools.
const { NODE_ENV: _production, ...BOX_ENV } = process.env;
// A new sandbox takes seconds to start; the stand-in keeps that, so each check run can be seen.
const BOX_START_S = 4;

const run = promisify(execFile);
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...AUTHOR, ...args], { encoding: "utf8" }).trim();

function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Commits one of the saved changes under fleet-map/ in cwd. */
function commit(cwd, patch, message) {
  git(cwd, "apply", "--whitespace=nowarn", "--index", join(CHANGES, patch));
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

function executable(path, script) {
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

async function until(check, what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(100)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error("the demo waited too long for " + what);
}

/** Turns the factory on under its limits and saves today's runs as the runner does; the app counts them. */
function seedFactory(cfg, env) {
  const timeZone = "UTC", now = Date.now();
  writeFactoryPlan(cfg, { timeZone, window: null, runsPerDay: FACTORY.perDay });
  setFactoryState(cfg, "running", env);
  const gap = (now - dayOf(now, timeZone).start) / (FACTORY.today.length + 1);
  writeFiles(join(cfg.stateDir, "runner", "pattern-runs", cfg.project), Object.fromEntries(FACTORY.today.map((status, index) => {
    const run = { id: "factory" + index, pattern: "factory", task: "Work the backlog", status, active: "pm", startedAt: Math.round(now - gap * (index + 0.5)), definition: { roles: [{ id: "pm" }], handoffs: [] }, sessions: {}, instances: {}, live: [] };
    return [run.id + ".json", JSON.stringify(run)];
  })));
}

/** The thread store in memory, for what the UI asks of it; the real one is the postgres bus (lib/threads.ts). */
function memoryThreads(project) {
  const threads = [];
  const settings = new Map();
  const find = (id) => threads.find((thread) => thread.id === id) ?? (() => { throw Object.assign(new Error("Unknown thread"), { status: 404 }); })();
  const change = (id, fields) => Object.assign(find(id), fields, { updatedAt: Date.now() });
  const members = (thread) => thread.sessions.map((session) => ({ session, member: true, listening: settings.get(`${thread.id} ${session}`) ?? null }));
  return {
    list: async () => structuredClone(threads),
    get: async (id) => structuredClone(find(id)),
    create: async (fields) => {
      const at = Date.now();
      threads.unshift({ id: "th_" + randomBytes(8).toString("hex"), project, title: "", worktree: "", branch: "", baseRef: "", purpose: "", status: "active", pinned: false, titleSource: "auto", leadSession: null, sessions: [], prs: [], createdAt: at, updatedAt: at, ...fields });
      return structuredClone(threads[0]);
    },
    update: async (id, fields) => structuredClone(change(id, fields)),
    moveSession: async (id, session) => structuredClone(change(id, { sessions: [...new Set([...find(id).sessions, session])] })),
    // As the store does, a thread without a folder takes the one of its first session.
    sync: async ({ sessions }) => {
      for (const { address, worktree, cwd } of sessions) {
        const thread = threads.find((item) => item.sessions.includes(address) && !item.worktree);
        if (thread) thread.worktree = worktree || cwd;
      }
      return {};
    },
    channel: async (id) => ({ thread: find(id), sessions: members(find(id)) }),
    setListening: async (thread, session, listening) => { settings.set(`${thread} ${session}`, listening); return { thread, session, listening }; },
    messages: async () => ({ events: [], more: false }),
    listeners: async () => [...settings].map(([key, listening]) => ({ thread: key.split(" ")[0], session: key.split(" ")[1], listening })),
  };
}

/** Builds the machine under dir and returns the UI plus the handles the scenario drives the agents with. */
export async function demoWorld({ dir, home, path }) {
  const bin = join(dir, "bin");
  const root = join(dir, PROJECT);
  const configHome = join(home, ".config");
  for (const folder of [bin, root, join(configHome, "temmo")]) mkdirSync(folder, { recursive: true });
  for (const { harness } of ATTEMPTS) executable(join(bin, harness), `echo '{"loggedIn":true}'`);
  executable(join(bin, "openshell"), `unset NODE_ENV; case "$1 $2" in "status "*) exit 0;; "sandbox create") sleep ${BOX_START_S};; esac\nFAKE_OPENSHELL_STATE='${join(bin, "boxes.json")}' exec '${process.execPath}' '${FAKE_OPENSHELL}' "$@"`);
  const socket = join(bin, "runner.sock");
  writeFileSync(socket, "");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  commit(root, "starter.patch", "feat: fleet map starter");

  // The UI posts with an operator token, so the bus marks its messages operator-verified.
  const operatorToken = "op_demo_" + randomBytes(12).toString("hex");
  const bus = await startFakeNtfy({ operatorToken });
  const env = {
    PATH: [bin, dirname(process.execPath), path].join(":"), HOME: home, CODEX_HOME: join(home, ".codex"),
    XDG_CONFIG_HOME: configHome, XDG_DATA_HOME: join(home, ".local/share"), TEMMO_STATE_DIR: join(dir, "state"), TEMMO_POLL_INTERVAL_MS: "0",
    TEMMO_OPENSHELL_SANDBOX: "demo-box", TEMMO_RUNNER_SOCKET: socket,
    TEMMO_BUILDER_NODE: "none", TEMMO_BUILDER_GIT: "none", TEMMO_BUILDER_GIT_CORE: "none", TEMMO_BUILDER_ONCEBITTEN: "none",
  };
  writeFileSync(join(configHome, "temmo", "projects.json"), JSON.stringify([{ root, project: PROJECT, url: bus.url, peers: ATTEMPTS.map((item) => item.harness).join(",") }]));
  writeFileSync(join(configHome, "temmo", "defaults.json"), JSON.stringify({ previews: true, concurrency: { factoryRuns: FACTORY.atOnce } }));
  const [loaded] = loadProjects(env, { host: "operator" });
  const operator = { ...loaded, operatorToken };
  saveCheckCommands(operator, CHECKS);
  seedFactory(operator, env);

  const records = new Map();
  const own = (n, fields) => { records.set(n, { ...records.get(n), ...fields, updatedAt: Date.now() }); writeOwned(operator, records.get(n)); };
  const sessionCfg = (n) => ({ ...loadConfig({ ...env, TEMMO_URL: bus.url, TEMMO_PROJECT: PROJECT, TEMMO_PEER: records.get(n).harness, TEMMO_SESSION: records.get(n).label }), session: records.get(n).label });
  const say = (n, event) => publishEvent(sessionCfg(n), records.get(n).harness, event);
  const comparison = () => readComparison(operator, records.get(1).attempt.of);

  const servers = [];
  /** Attempt n builds and serves its own code and offers it; the fake CLI forwards to the port written in its sandbox's home. */
  const offerPreview = async (n) => {
    const { harness, cwd } = records.get(n);
    await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd, env: BOX_ENV });
    const vite = (...args) => [join(cwd, "node_modules/vite/bin/vite.js"), ...args];
    await run(process.execPath, vite("build"), { cwd, env: BOX_ENV });
    const server = spawn(process.execPath, vite("preview", "--host", "127.0.0.1", "--port", "0"), { cwd, env: { NO_COLOR: "1" }, stdio: ["ignore", "pipe", "inherit"] });
    servers.push(server);
    let said = "";
    server.stdout.on("data", (text) => { said += text; });
    const port = Number(await until(() => said.match(/127\.0\.0\.1:(\d+)/)?.[1], "the preview server"));
    const sandbox = sessionSandbox({ harness, project: PROJECT, cwd });
    writeFiles(join(bin, "sandboxes", sandbox, "home"), { ".fake-opencode-port": String(port) });
    await proposePreview(sessionCfg(n), { port, reason: PREVIEW }, { env: { ...env, OPENSHELL_SANDBOX: sandbox }, harness });
  };

  const runner = {
    health: async () => OK,
    queuedStarts: async () => ({ status: 200, body: { starts: [] } }),
    close: async (address) => {
      for (const [n, record] of records) if (record.address === address) own(n, { status: "ended" });
      return { status: 200, body: { status: "ended" } };
    },
    start: async ({ harness, attempt, place, base, branch, model }) => {
      const id = randomUUID();
      const label = sessionLabel(id);
      const cwd = join(root, ".claude", "worktrees", worktreeNames(harness, Date.now()).name);
      git(root, "worktree", "add", "-q", ...(branch ? ["-b", branch] : ["--detach"]), cwd, base);
      own(attempt.n, { v: 1, address: `${harness}#${label}`, peer: harness, harness, label, session: label, project: PROJECT, attempt, place, cwd, status: "running", approvals: [], ...(model ? { model } : {}) });
      const proc = { pid: process.pid, start: processStart(process.pid) };
      await recordSession(sessionCfg(attempt.n), { id, cwd, harness, event: "owned", proc, managed: true, sandbox: place === "openshell" });
      // Every agent's instructions tell it to call set_identity when it starts a task.
      if (attempt.n) await setIdentity(sessionCfg(attempt.n), { name: ATTEMPTS[attempt.n - 1].name });
      return { status: 201, body: { session: `${harness}#${label}` } };
    },
  };
  const threads = memoryThreads(PROJECT);
  const ui = createUi({
    projects: [operator], env, models: async () => MODELS, hasDraft: async () => false, previewAddress: () => "127.0.0.1", threadClient: () => threads,
    runner: () => new Proxy(runner, { get: (target, name) => target[name] ?? (name === "then" ? undefined : async () => OK) }),
  });

  return {
    ui, operator, records, comparison, offerPreview,
    /** Ends attempt n's turn as the runner does: its commit and our visual fixes on its branch, the saved ref, its last words and its record. */
    finish: async (n) => {
      const { harness, message, report } = ATTEMPTS[n - 1];
      const { cwd, label, address } = records.get(n);
      commit(cwd, harness + ".patch", message);
      const sha = commit(cwd, harness + "-visual.patch", "fix: small visual fixes");
      git(cwd, "update-ref", "refs/temmo/saved/" + label, sha);
      await say(n, { type: EventType.TEXT_MESSAGE_CHUNK, messageId: "report-" + n, delta: report });
      // The model the session ran on, which names the attempt.
      appendTurnUsage(join(operator.stateDir, PROJECT, "turn-usage.jsonl"), turnRecords([], { harness, model: MODELS[harness][0], ts: Date.now(), run: null, node: null, pr: null, address }));
      own(n, { status: "idle", lastReport: { outcome: "success", text: report, at: Date.now() } });
    },
    /** Answers as the reviewer session, in the letters it was given; REVIEW names the attempts by number. */
    review: async () => {
      const { order } = (await until(() => records.has(0) && comparison()?.review?.state === "running" && comparison().review, "the reviewer to start"));
      const letter = (n) => LETTERS[order.indexOf(Number(n))];
      const named = (text) => text.replace(/\{(\d)\}/g, (_all, n) => `{${letter(n)}}`);
      const differences = REVIEW.rows.map(([what, ...cells]) => ({ what, ...Object.fromEntries(cells.map((cell, index) => [letter(index + 1), cell])) }));
      own(0, { status: "idle", lastReport: { outcome: "success", at: Date.now(), text: JSON.stringify({ differences, pick: letter(REVIEW.pick), why: named(REVIEW.why), instead: named(REVIEW.instead) }) } });
    },
    /** Attempt n reads the operator's message and calls request_pr; the runner's push and GitHub's answer are stood in. */
    openPr: async (n) => {
      const cfg = sessionCfg(n);
      const { address } = records.get(n);
      const { branch } = comparison().attempts[n - 1];
      const [message] = await until(async () => { const found = await claimInbox(cfg); return found.length && found; }, "the operator's message");
      own(n, { status: "running" });
      await delay(900);
      await say(n, { type: EventType.TOOL_CALL_CHUNK, toolCallId: "pr", toolCallName: "mcp__temmo__request_pr", delta: JSON.stringify({ summary: ATTEMPTS[n - 1].message }) });
      await delay(1200);
      await say(n, { type: EventType.TOOL_CALL_RESULT, toolCallId: "pr", messageId: "pr-result", content: JSON.stringify({ status: "done", url: PR_URL, created: true, branch }), metadata: { temmo: { toolCallName: "mcp__temmo__request_pr" } } });
      await sendMessage(cfg, "all", `PR opened for ${address} from ${branch}: ${PR_URL}`);
      await say(n, { type: EventType.TEXT_MESSAGE_CHUNK, messageId: "pr-open", delta: ATTEMPTS[n - 1].opened });
      own(n, { status: "idle" });
      return message;
    },
    close: async () => { for (const server of servers) server.kill(); await ui.close(); await bus.close(); },
  };
}
