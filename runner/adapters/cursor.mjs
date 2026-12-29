// Cursor adapter: one `<cursor cli> acp` child per owned session over stdio JSON-RPC, optionally inside an OpenShell sandbox.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOW_HOST_AGENT_ENV } from "../../lib/agent-guard.ts";
import { connect, errorText } from "../../lib/acp/connection.ts";
import { acpMcpServers, adoptConfig, cancelApprovals, handleNotify, handleRequest, interruptRun, modelsOf, respond, resumeMethod, setModel, startRun, threadOf } from "../../lib/acp/session.ts";
import { autoDefaults } from "../../lib/config.ts";
import { exportSpans, otlpEndpoint, runRecorder } from "../../lib/cursor-trace.ts";
import { cursorBinary } from "../../lib/harness.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { argv, LAUNCH_BINARY } from "../../lib/harness.ts";
import { permissionSettings } from "../contract.ts";
import { builderPolicy } from "../../lib/builder.ts";
import { MANAGED_ENV, subagentDenial } from "../../lib/subagent-guard.ts";
import { toolListEnv } from "../../lib/tool-sets.ts";
import {
  destroyOwnedSandboxes, ensureSandbox as ensureSandboxIn, execArgv as sandboxExecArgv, runTool, refreshSandboxPolicies,
  sandboxLabels, sandboxName as sandboxNameFor, teamSandboxName, uploadFile, uploadLogins, uploadSecret, uploadTree,
} from "../../lib/sandbox.ts";
import { TOOL_ENV, uploadToolchain } from "../../lib/sandbox-tools.ts";
import { boxName, boxOf, boxOwner } from "../../lib/session-box.ts";
import { sandboxBus, sandboxDefaults } from "../../lib/builder/policy.ts";
import { sandboxBusMcpServer, uploadAppTree } from "../../lib/sandbox-app.ts";
// The landing lives in lib/sandbox-claims.ts; re-exported so imports of cursor.mjs keep working.
import { keepAfterClose, makeExec, ownCopy, setAsideWork, syncBackWork, syncSandboxBack, uploadClone } from "../../lib/sandbox-claims.ts";
export { acpMcpServers, errorText, syncSandboxBack, uploadClone };

// ACP protocolVersion 1 and the method names come from the ACP spec; `agent acp` answered `initialize`
// with protocolVersion 1 on 2026-11-22 (docs/owned-sessions-contract.md, Cursor adapter).
const PROTOCOL_VERSION = 1;
const SETUP_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 60_000;
const CLIENT = { name: "temmo-runner", version: "0" };
const OWNED = { TEMMO_OWNED: "cursor" };
// Where a sandbox session's worktree lives inside the sandbox and the home its CLI runs with.
const SANDBOX_ROOT = "/sandbox";
const SANDBOX_HOME = "/sandbox/home";
const SANDBOX_BIN = "/sandbox/bin";
// The host bus, as the runner's sandbox stage publishes it (BUS_URL, lib/builder/policy.ts). The file is the only copy of the bearer token.
const TOKEN_IN = `${SANDBOX_HOME}/.config/temmo/ntfy-token`;
// The name the CLI is launched by inside a sandbox, whatever it is called on the host.
const SANDBOX_LAUNCHER = LAUNCH_BINARY.cursor;
// The CLI marks itself non-dumpable unless this is set; OpenShell then cannot read its /proc/<pid>/exe and denies its sockets (lib/builder.ts).
const SANDBOX_CURSOR_ENV = { CURSOR_AGENT_ALLOW_PROCESS_INSPECTION: "1" };
// How long shutdown waits for killed CLIs to exit before it waits on their sandbox releases.
const SHUTDOWN_EXIT_WAIT_MS = 5_000;
// The sandbox has no temmo hook script, so a managed child's subagentStart hook is a shell line gated on its env.
// Cursor has no switch that turns native subagents off (docs/spawn-agent-spec.md, A3); the sandbox is shared per project.
const quoteSh = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const SANDBOX_HOOKS = `${JSON.stringify({ version: 1, hooks: { subagentStart: [{
  command: `cat >/dev/null; if [ "$${MANAGED_ENV}" = 1 ]; then printf '%s\\n' ${quoteSh(JSON.stringify(subagentDenial("cursor")))}; else printf '{}\\n'; fi`, timeout: 10,
}] } }, null, 2)}\n`;

// The temmo bus MCP server a host session gets in session/new and load; a sandbox has no node or app tree to run it.
const BUS_MCP_SCRIPT = fileURLToPath(new URL("../../scripts/temmo-mcp.mjs", import.meta.url));
// Env the bus MCP server needs to find its config and project; secrets stay out of the ACP request.
const BUS_MCP_ENV = /^(HOME|PATH|XDG_[A-Z_]+|TEMMO_[A-Z0-9_]+)$/;
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|KEY/;

/** The OpenShell sandbox name for a project: ai-collab-<project>, lowercase, at most 40 characters of project. */
export const sandboxName = (project) => sandboxNameFor(project);

/** Argv of the ACP server: `--force` or `--auto-review` when the mode asks for it, `--model` when one is named, then `acp`. */
export function acpArgs({ force = false, autoReview = false, model } = {}) {
  return argv("cursor", "acp", { force, autoReview, model })[1];
}

// The bus MCP server's env: HOME, PATH, XDG and TEMMO variables without secrets, then its peer and project. TEMMO_OWNED
// is stripped from the host list (it marks the harness process, not the MCP child) and re-added for a sandboxed
// session, where it is the only thing that tells request_pr and fetch_origin a runner owns the session: without it
// request_pr falls back to a Create PR card, and a sandbox has no host branch for that card to open.
function busMcpEnv(env, project, owned = false) {
  const vars = Object.entries(env).filter(([name]) => BUS_MCP_ENV.test(name) && !SECRET_ENV.test(name) && name !== "TEMMO_OWNED");
  const fixed = { TEMMO_PEER: "cursor", ...(project ? { TEMMO_PROJECT: project } : {}), ...(owned ? { TEMMO_OWNED: "cursor" } : {}) };
  return [...vars.filter(([name]) => !Object.hasOwn(fixed, name)), ...Object.entries(fixed)].map(([name, value]) => ({ name, value: String(value) }));
}

/**
 * The mcpServers of session/new, load and resume: the bus server on the host (a configured server of the same name
 * replaces it), then the configured ones; http and sse servers only when initialize advertised that transport.
 */
export function sessionMcpServers({ place, project, env = {}, configured, mcpCapabilities = {} } = {}) {
  const extra = acpMcpServers(configured);
  // A sandbox session runs the copy prepareSandbox staged under /sandbox/tools; a host session runs this checkout's.
  const bus = extra.some((s) => s.name === "temmo") ? []
    : place === "openshell" ? [sandboxBusServer(project, { owned: true })]
      : [{ name: "temmo", command: process.execPath, args: [BUS_MCP_SCRIPT, "cursor"], env: busMcpEnv(env, project) }];
  return [...bus, ...extra].filter((s) => (s.type === "http" ? mcpCapabilities.http === true : s.type === "sse" ? mcpCapabilities.sse === true : true));
}

// The bus MCP server inside a sandbox, in the ACP shape (env as name/value pairs). owned adds TEMMO_OWNED so
// request_pr and fetch_origin know a runner holds the session.
function sandboxBusServer(project, { owned = false } = {}) {
  const server = sandboxBusMcpServer({ project, peer: "cursor" });
  const env = { ...server.env, ...(owned ? { TEMMO_OWNED: "cursor" } : {}) };
  return { name: "temmo", command: server.command, args: server.args, env: Object.entries(env).map(([name, value]) => ({ name, value: String(value) })) };
}

/**
 * Argv that runs the Cursor CLI inside a sandbox: `openshell sandbox exec` with the session's workdir, the owned
 * marker, and the CLI's home (so it reads the auth file written there) . The CLI name defaults to `cursor-agent`,
 * the name inside the sandbox image, not the host's.
 */
export function execArgv({ openshell, sandbox, args, binary = LAUNCH_BINARY.cursor, workdir, env = {} }) {
  return sandboxExecArgv({
    openshell, sandbox, workdir, command: [binary, ...args],
    env: { TEMMO_OWNED: "cursor", ...env },
  });
}

export { runTool };

// The MCP servers whose tools never ask: temmo's own, and the temmo-code server it runs beside. Cursor titles a tool
// "<server>-<tool>: <tool>" (measured 2026-12-20: "temmo-reply_to_operator: reply_to_operator", "temmo-send: send"),
// so the server name is the part before the first "-". Another agent's server ("pulsar-send: send") still asks.
const TEMMO_MCP_SERVERS = new Set(["temmo", "temmo-code"]);

/** Whether a Cursor tool title names one of temmo's own MCP tools, which the operator never approves by hand. */
export function temmoTool(title) {
  if (typeof title !== "string") return false;
  const server = title.slice(0, title.indexOf("-"));
  return title.includes("-") && TEMMO_MCP_SERVERS.has(server);
}

function forceOf(permission, place, runnerEnv = {}) {
  const force = permission?.force === true;
  // OpenShell is the boundary. On the host, run-everything is the same operator choice the other harnesses get:
  // it needs TEMMO_ALLOW_HOST_AGENT=1 in the runner's own env — the session env is stripped of every TEMMO_* key
  // (childEnv, lib/sessions/launch.ts) — else the start is refused with the flag to set.
  if (force && place !== "openshell" && runnerEnv[ALLOW_HOST_AGENT_ENV] !== "1") {
    throw new Error(`cursor full-access runs only in openshell; set ${ALLOW_HOST_AGENT_ENV}=1 on the runner to allow it on the host`);
  }
  return force;
}

/**
 * Uploads what a sandbox session needs and returns the exec env and workdir.
 *
 * Verified flow (docs/owned-sessions-contract.md, OpenShell): a sandbox gets no host bind mount, so the worktree
 * is uploaded before the run and downloaded after it; the CLI tree is uploaded once under SANDBOX_ROOT; auth is the
 * host's `$XDG_CONFIG_HOME/cursor/auth.json` (or `~/.config/cursor/auth.json`), written to a 0600 temp file and
 * uploaded, never passed in argv or --env, so it never reaches a log. Missing auth is not fatal: the CLI asks to log in.
 * The bus token is uploaded the same way when the host has one, and defaults.json points tokenFile at that path,
 * so send_to_all, reply_to_operator and ask_question can publish. A team worktree reuses the clone and still
 * gets the token: the marker skips only the worktree upload.
 */
export async function prepareSandbox({ openshell, env, sandbox, cwd, home = homedir(), project = "", cursorTree, launcher = SANDBOX_LAUNCHER, staged = new Set(), landed = new Set(), reuseWorktree = false, managed = false, toolEnv = {}, log = () => {} }) {
  const remoteWork = `${SANDBOX_ROOT}/work`;
  const workdir = `${remoteWork}/${basename(cwd)}`;
  const marker = `${SANDBOX_ROOT}/.team-worktree-ready`;
  const exec = (command) => runTool(openshell, sandboxExecArgv({ openshell, sandbox, command }).slice(1), { env });
  const ready = reuseWorktree && (await exec(["test", "-f", marker])).code === 0;
  if (!ready) {
    if (existsSync(join(cwd, ".git"))) {
      await setAsideWork({ env, exec: makeExec(openshell, env), sandbox, cwd, landed: landed.has(workdir), log, label: "cursor" });
      await uploadClone({ openshell, env, sandbox, cwd, remote: remoteWork });
      landed.delete(workdir);
    } else await uploadTree({ openshell, env, sandbox, local: cwd, remote: remoteWork });
    if (reuseWorktree && (await exec(["touch", marker])).code !== 0) throw new Error("Could not mark team worktree ready");
  }
  await uploadToolchain({ openshell, env, sandbox, label: "cursor", log });
  // The app scripts the sandbox's bus MCP server runs; stageNtfy below stages the bus config and token.
  await uploadAppTree({ openshell, env, sandbox });
  const execEnv = { ...TOOL_ENV, HOME: SANDBOX_HOME, XDG_CONFIG_HOME: `${SANDBOX_HOME}/.config`, ...toolListEnv(toolEnv) };
  if (cursorTree) {
    // The host install tree is about 500 MB, so it is uploaded once per sandbox and reused after that; the
    // bin/ symlink is one small upload and always replaces the old target.
    if (!staged.has(sandbox)) {
      await uploadTree({ openshell, env, sandbox, local: cursorTree, remote: `${SANDBOX_ROOT}/agent` });
      staged.add(sandbox);
    }
    const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-bin-"));
    try {
      mkdirSync(join(dir, "bin"));
      symlinkSync(join(SANDBOX_ROOT, "agent", basename(cursorTree), launcher), join(dir, "bin", SANDBOX_LAUNCHER));
      // Its own directory (/sandbox/bin), so a second session's upload never lands on the first's.
      await uploadTree({ openshell, env, sandbox, local: join(dir, "bin"), remote: SANDBOX_ROOT, gitIgnore: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    execEnv.PATH = `${SANDBOX_BIN}:${TOOL_ENV.PATH}`;
  } else {
    // Nothing to upload: the binary must already be on the sandbox's own PATH (an image that ships it).
    log(`cursor: no CLI install tree found for ${launcher}; the sandbox's own PATH must have it`);
  }
  const authPath = [join(home, ".config", "cursor", "auth.json"), join(home, ".cursor", "auth.json")].find((p) => existsSync(p));
  if (authPath) {
    await uploadAuth({ openshell, env, sandbox, authPath, log });
  } else {
    log("cursor: no host auth.json found; the sandbox CLI will ask to log in");
  }
  // Claude and Codex logins too, as builders get them (operator decision 2026-11-23).
  await uploadLogins({ openshell, env, sandbox, home, remoteHome: SANDBOX_HOME, log });
  await stageNtfy({ openshell, env, sandbox, project, workdir, log });
  if (managed) {
    await stageHooks({ openshell, env, sandbox });
    execEnv[MANAGED_ENV] = "1";
  }
  return { workdir, env: execEnv };
}

// Writes the user-level hooks.json the sandbox CLI reads from $HOME/.cursor; a failure fails the start, so no child runs unblocked.
async function stageHooks({ openshell, env, sandbox }) {
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-hooks-"));
  try {
    writeFileSync(join(dir, "hooks.json"), SANDBOX_HOOKS);
    await uploadFile({ openshell, env, sandbox, local: join(dir, "hooks.json"), remoteDir: `${SANDBOX_HOME}/.cursor` });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The host's bus token file from defaults.json, or "" when none is configured.
function hostTokenFile(env) {
  const file = autoDefaults(env)?.tokenFile;
  return typeof file === "string" && existsSync(file) ? file : "";
}

// Uploads the bearer token and points the sandbox MCP at that file. The token stays out of argv, env and logs.
async function stageNtfy({ openshell, env, sandbox, project, workdir, log }) {
  const token = hostTokenFile(env);
  if (!token) return;
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-ntfy-"));
  try {
    const ntfy = sandboxBus(TOKEN_IN);
    const config = join(dir, "temmo");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "defaults.json"), sandboxDefaults({ tokenFile: TOKEN_IN }), { mode: 0o600 });
    if (project && workdir) writeFileSync(join(config, "projects.json"), `${JSON.stringify([{ root: workdir, project, ...ntfy }], null, 2)}\n`, { mode: 0o600 });
    // The directory upload replaces temmo/, so the token file goes in after it and is not wiped.
    await uploadTree({ openshell, env, sandbox, local: config, remote: dirname(dirname(TOKEN_IN)), gitIgnore: false });
    await uploadSecret({ openshell, env, sandbox, file: token, remoteDir: dirname(TOKEN_IN), name: basename(TOKEN_IN) });
  } catch (error) {
    log(`cursor: could not stage the bus token; sends from the sandbox will be refused (${error.message.split("\n")[0]})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Copies the auth file in through a 0600 temp file (a single-file upload keeps the mode), then deletes the temp file.
async function uploadAuth({ openshell, env, sandbox, authPath, log }) {
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-auth-"));
  const copy = join(dir, "auth.json");
  try {
    let auth = "";
    try { auth = readFileSync(authPath, "utf8"); } catch { auth = ""; }
    if (!auth) { log("cursor: the host auth.json is unreadable; the sandbox CLI will ask to log in"); return; }
    writeFileSync(copy, auth, { mode: 0o600 });
    await uploadFile({ openshell, env, sandbox, local: copy, remoteDir: `${SANDBOX_HOME}/.config/cursor` });
  } catch (error) {
    log(`cursor: could not stage the sandbox auth file; the CLI will ask to log in (${error.message})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The network policy a Cursor sandbox gets when TEMMO_OPENSHELL_POLICY names none: Cursor's API and the host's bus, for the uploaded CLI's binaries. */
export function cursorPolicy(cursorTree) {
  const inTree = `${SANDBOX_ROOT}/agent/${basename(cursorTree)}`;
  let files = [];
  try {
    files = readdirSync(cursorTree).filter((f) => { const st = statSync(join(cursorTree, f)); return st.isFile() && (st.mode & 0o111) !== 0; });
  } catch { /* no tree: the policy names no binary */ }
  return builderPolicy({ harness: "cursor", binaries: files.map((f) => `${inTree}/${f}`), packages: true });
}

// Writes cursorPolicy to a private file once per adapter and returns its path; "" without a CLI tree.
function writePolicy(cursorTree) {
  if (!cursorTree) return "";
  const dir = mkdtempSync(join(tmpdir(), "temmo-cursor-policy-"));
  const file = join(dir, "policy.yaml");
  writeFileSync(file, `${JSON.stringify(cursorPolicy(cursorTree), null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** Maps AG-UI output for one harness session: a run, its text and tool calls, and its approval cards. */
export default function cursorAdapter(config = {}) {
  const envOf = config.env ?? {};
  const openshellBin = envOf.TEMMO_OPENSHELL_BIN || "openshell";
  // Both resolve against the caller's PATH: the service may start with a bare one.
  const lookupPath = config.path ?? envOf.PATH ?? process.env.PATH ?? "";
  const cursorBin = envOf.TEMMO_CURSOR_BIN || cursorBinary(lookupPath);
  // The CLI tree uploaded into a sandbox: the version directory that holds the host binary's real path.
  const cursorTree = envOf.TEMMO_CURSOR_TREE || treeOf(cursorBin, lookupPath);
  let policyPath = envOf.TEMMO_OPENSHELL_POLICY || "";
  // writePolicy's temp dir ("" when the env names the policy), removed when its last session releases or at shutdown.
  let policyDir = "";
  let policyUsers = 0;
  const connections = new Set();
  // Set by suspend() when the runner stops: no session releases its sandbox from then on.
  let suspended = false;
  // Sandbox releases in flight, including those a dying CLI starts; shutdown waits for them.
  const releasing = new Set();
  // One sandbox per project, reused: created by the first session and deleted when the last one closes.
  const sandboxes = new Map();
  // Sessions restored after a runner restart, by address. Each holds a claim on its sandbox until it resumes or closes.
  const restored = new Map();
  // Sandboxes whose (large) CLI tree is already uploaded; it is only re-uploaded into a new sandbox.
  const stagedTrees = new Set();
  // Sandbox copies whose loose work this runner landed; a later fresh open may replace them.
  const landedCopies = new Set();

  // Starts the ACP child (inside the sandbox for openshell) and negotiates initialize; returns the session state.
  async function attach(spec, ctx) {
    const force = forceOf(spec.permission, spec.place, envOf);
    const cursorArgs = acpArgs({ force, autoReview: spec.permission?.autoReview === true, model: spec.model });
    const env = { ...spec.env, ...OWNED };
    let argv;
    // A claimed sandbox (and the session that holds it) is released again on any failure below.
    let sandbox = null;
    // A restored session already holds its claim on the sandbox: resuming takes it over instead of counting a second one.
    const held = spec.address ? restored.get(spec.address) : undefined;
    if (held) restored.delete(spec.address);
    const session = {
      harness: "cursor", title: "Cursor", autoAllow: (title) => (temmoTool(title) ? "temmo tool" : ""), exportRun,
      newTrace: (s) => runRecorder({ address: threadOf(s), role: "runner", model: s.model }),
      sessionId: null, run: null, approvals: new Map(), tools: new Map(), closed: false, ctx, sandbox: null, env, cwd: spec.cwd, model: spec.model, project: spec.project, owned: ownerOf(spec),
      // Grant keys (lib/acp/permission.ts grantKey) the operator allowed for the rest of this session; the runner answers those itself.
      // Seeded from the owned record: the adapter is rebuilt for every turn, so an in-memory-only set asked the operator
      // again on each reply (measured 2026-12-20: temmo-reply_to_operator prompted on every turn of one session).
      grants: new Set(Array.isArray(spec.grants) ? spec.grants : []), loading: false, configOptions: null, modelState: null, init: null, place: spec.place, mcpConfigured: spec.mcpServers,
    };
    try {
      if (spec.place === "openshell") {
        // One sandbox per project, reused: created by the first session and deleted when the last one closes.
        const name = sandboxOf(spec);
        if (!policyPath) {
          policyPath = writePolicy(cursorTree);
          policyDir = policyPath && dirname(policyPath);
        }
        if (policyDir) {
          policyUsers++;
          session.policyDir = policyDir;
        }
        sandbox = await ensureSandboxIn({ openshell: openshellBin, env, name, policy: policyPath, labels: sandboxLabels({ project: spec.project, ...ownerOf(spec) }) });
        if (!held) claim(sandbox, spec.cwd);
        session.sandbox = sandbox;
        const prepared = await prepareSandbox({
          openshell: openshellBin, env, sandbox, cwd: spec.cwd, home: spec.home ?? spec.env?.HOME, project: spec.project, cursorTree,
          staged: stagedTrees, landed: landedCopies, reuseWorktree: Boolean(spec.patternRun), managed: spec.managed === true, toolEnv: spec.env, log: (l) => ctx.log(l),
        });
        argv = execArgv({ openshell: openshellBin, sandbox, args: cursorArgs, workdir: prepared.workdir, env: { ...prepared.env, ...SANDBOX_CURSOR_ENV } });
        // The CLI runs in the sandbox, so it must be told the sandbox path, not the host's.
        session.remoteCwd = prepared.workdir;
      } else {
        argv = [cursorBin, ...cursorArgs];
      }
    } catch (error) {
      await closeSandbox(session);
      throw error;
    }
    const conn = connect(argv, {
      name: "cursor-agent", process: "cursor-agent acp",
      env,
      cwd: spec.place === "openshell" ? undefined : spec.cwd,
      log: (line) => ctx.log(line),
      onRequest: (message) => handleRequest(session, conn, message),
      onNotify: (method, params) => handleNotify(session, method, params),
    });
    connections.add(conn);
    ctx.signal.addEventListener("abort", () => conn.kill(), { once: true });
    // A CLI that dies on its own (crash, sandbox delete) gives up its claim too, so no sandbox is left behind, and
    // must show the session offline, or later messages are accepted and lost (runner/adapters/acp.ts does the same).
    void conn.closed.then(() => {
      connections.delete(conn);
      if (session.sandbox) closeSandbox(session).catch(() => {});
      if (!session.closed) ctx.exited?.(conn.dead?.message ?? "cursor-agent acp exited");
    });
    try {
      const init = await conn.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: CLIENT,
      }, SETUP_TIMEOUT_MS);
      session.init = init ?? {};
      if (spec.requireLoad && !resumeMethod(session)) throw new Error("the Cursor CLI advertises neither session/resume nor loadSession; the session cannot resume");
      return { conn, session };
    } catch (error) {
      // The CLI may have died before initialize answered; closing the connection is what ends a sandbox run.
      // session.closed marks a refused start, which is an error of the start, not an exit to report.
      session.closed = true;
      conn.kill();
      connections.delete(conn);
      await closeSandbox(session);
      throw error;
    }
  }

  // The mcpServers this session sends on every session/new, load and resume.
  const mcpServersOf = (session) => sessionMcpServers({
    place: session.place, project: session.project, env: session.env, configured: session.mcpConfigured, mcpCapabilities: session.init?.agentCapabilities?.mcpCapabilities,
  });

  // Each run's OTLP trace (lib/cursor-trace.ts): model and tool calls; ACP reports no token counts. Never awaited.
  function exportRun(run, status) {
    if (run.trace) void exportSpans(run.trace.spans({ status }), { endpoint: otlpEndpoint({ ...process.env, ...envOf }) });
  }

  // The sandbox a session lives in: its team run's, else its project's. Deterministic, so a restart can name it again.
  const sandboxOf = ({ project, patternRun, cwd }) => (patternRun ? teamSandboxName(project, patternRun) : boxOf(cwd) ? boxName("cursor", project, cwd) : sandboxName(project));

  // The label kind and owner of a session's sandbox: its team run's, else its project's shared one.
  const ownerOf = ({ patternRun, project, cwd }) => (patternRun ? { kind: "team", owner: patternRun } : { kind: "session", owner: boxOf(cwd) ? boxOwner("cursor", project, cwd) : project });

  // Counts a session's claim on its project's sandbox; the sandbox is deleted when the last claim goes.
  function claim(name, cwd) {
    const known = sandboxes.get(name) ?? { cwd, refs: 0, open: [] };
    known.refs += 1;
    known.open.push(cwd);
    sandboxes.set(name, known);
  }

  // Copies a sandbox session's edits back to the host worktree, then drops the session's claim on the sandbox;
  // the sandbox is deleted when no session holds it any more. Logs rather than throws, and runs at most once.
  function closeSandbox(session, tell) {
    // A runner stop keeps the sandbox: the session resumes into it after the restart (restore re-claims it).
    if (suspended) return Promise.resolve(true);
    if (!session.release) {
      session.release = releaseSandbox(session, tell);
      releasing.add(session.release);
      session.release.finally(() => releasing.delete(session.release)).catch(() => {});
    }
    return session.release;
  }

  // Removes the written policy dir; the next sandbox session writes a fresh one.
  function dropPolicy() {
    if (!policyDir) return;
    rmSync(policyDir, { recursive: true, force: true });
    policyDir = "";
    policyPath = "";
    policyUsers = 0;
  }

  async function releaseSandbox(session, tell) {
    if (session.policyDir) {
      if (session.policyDir === policyDir && --policyUsers === 0) dropPolicy();
      session.policyDir = "";
    }
    const name = session.sandbox;
    session.sandbox = null;
    const log = session.ctx.log;
    if (!name) return true;
    const own = ownCopy(session.cwd);
    const landed = !session.cwd || await syncSandboxBack({ openshell: openshellBin, env: session.env, sandbox: name, cwd: session.cwd, log, stopping: () => suspended });
    session.landed = landed;
    const known = sandboxes.get(name);
    const at = known ? known.open.indexOf(session.cwd) : -1;
    if (at >= 0) known.open.splice(at, 1);
    // A copy that did not land, or that another open session still writes to, holds loose work of its own.
    if (own) landedCopies[landed && !known?.open.includes(session.cwd) ? "add" : "delete"](`${SANDBOX_ROOT}/work/${own.name}`);
    if (known) {
      known.refs = Math.max(0, (known.refs ?? 1) - 1);
      if (known.refs > 0) return true;
      sandboxes.delete(name);
    }
    // A team's next member reuses its worktree without a new upload.
    const mayRemove = () => session.owned.kind !== "team" && !sandboxes.has(name);
    if (await keepAfterClose({ env: session.env, exec: makeExec(openshellBin, session.env), sandbox: name, project: session.project, cwd: session.cwd || "", own, landed, mayRemove, log, label: "cursor", tell })) return landed;
    const out = await destroyOwnedSandboxes({ openshell: openshellBin, env: session.env, project: session.project, ...session.owned, legacyNames: [name], log });
    stagedTrees.delete(name);
    if (!out.ok) log(`cursor: could not delete sandbox ${name}: ${out.detail}`);
    return out.ok;
  }

  function makeHandle({ conn, session }) {
    return {
      get nativeId() { return session.sessionId; },
      async send(input) { return startRun(session, conn, input); },
      async interrupt() { interruptRun(session, conn); },
      async respond(interruptId, decision) { respond(session, interruptId, decision); },
      async setModel(modelId) { await setModel(session, conn, modelId); },
      models() { return modelsOf(session); },
      // Configured MCP servers outlive a runner restart, so resume sends the same list.
      resumeData() { return session.mcpConfigured === undefined ? {} : { mcpServers: session.mcpConfigured }; },
      // Copies the sandbox's commits to the host worktree for land finish; uncommitted work is refused so the two never diverge.
      async syncBack(opts) {
        if (!session.sandbox || !session.cwd) throw new Error("this session has no sandbox to copy back");
        return syncBackWork({
          openshell: openshellBin, env: session.env, exec: makeExec(openshellBin, session.env), sandbox: session.sandbox, cwd: session.cwd,
          log: session.ctx.log, landing: { label: "cursor", trailer: "Assisted-by: Cursor:cursor-agent" }, stopping: () => suspended, ...opts,
        });
      },
      // Closing a sandbox session ends its CLI, copies its edits back, then deletes the sandbox.
      async close(opts) {
        if (session.closed) return;
        session.closed = true;
        if (session.run) conn.notify("session/cancel", { sessionId: session.sessionId });
        cancelApprovals(session);
        conn.kill();
        // On a stop, shutdown() waits for this client: it needs a moment to stop its remote command.
        if (!suspended) connections.delete(conn);
        await closeSandbox(session, opts?.tell);
        return session.landed;
      },
    };
  }

  return {
    harness: "cursor",
    // Smart Auto (auto) is Cursor's own classifier: it runs safe calls and asks for the rest. Run everything is
    // full-access, in OpenShell or on the host with TEMMO_ALLOW_HOST_AGENT=1. A live mode change is not offered:
    // these are launch flags, and ACP session/set_mode only switches agent, plan and ask (probe 2026-12-20).
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: ["supervised", "auto", "full-access"], places: ["folder", "worktree", "openshell"] },

    async available(env = {}) {
      const out = await runTool(cursorBin, ["--version"], { env });
      return out.code === 0 ? { ok: true, detail: out.stdout.trim() } : { ok: false, detail: out.stderr.trim() || `${cursorBin} exited ${out.code}` };
    },

    async open(options, ctx) {
      const attached = await attach({ ...options, requireLoad: false }, ctx);
      try {
        const { session } = attached;
        const created = await attached.conn.request("session/new", { cwd: session.remoteCwd ?? options.cwd, mcpServers: mcpServersOf(session) }, SETUP_TIMEOUT_MS);
        session.sessionId = created.sessionId;
        adoptConfig(session, created);
        return makeHandle(attached);
      } catch (error) {
        // A refused session/new is an error of the start, not an exit: mark the session closed before the kill.
        attached.session.closed = true;
        attached.conn.kill();
        connections.delete(attached.conn);
        await closeSandbox(attached.session);
        throw error;
      }
    },

    async resume(record, ctx, env) {
      // The mode's place allowance is the runner's own setting, like forceOf: the record's session env is stripped of TEMMO_*.
      const settings = permissionSettings("cursor", record.permissionMode, record.place, envOf);
      if (settings.error) throw new Error(settings.error);
      const attached = await attach({
        project: record.project, cwd: record.cwd, place: record.place, permission: settings.settings,
        model: record.model, patternRun: record.patternRun, address: record.address, env, requireLoad: true, managed: record.managed === true,
        grants: record.grants,
        ...(record.resume?.mcpServers !== undefined ? { mcpServers: record.resume.mcpServers } : {}),
      }, ctx);
      try {
        const { session } = attached;
        session.sessionId = record.nativeId;
        const method = resumeMethod(session);
        session.loading = method === "session/load";
        try {
          adoptConfig(session, await attached.conn.request(method, { sessionId: record.nativeId, cwd: session.remoteCwd ?? record.cwd, mcpServers: mcpServersOf(session) }, TOOL_TIMEOUT_MS));
        } finally {
          session.loading = false;
        }
        return makeHandle(attached);
      } catch (error) {
        // A refused load is an error of the resume, not an exit: mark the session closed before the kill.
        attached.session.closed = true;
        attached.conn.kill();
        connections.delete(attached.conn);
        await closeSandbox(attached.session);
        throw error;
      }
    },

    // UNVERIFIED: the `--list-models` output format; lines are read as "<id>" or "<id> - <label>".
    async listModels(env = {}) {
      const out = await runTool(cursorBin, ["--list-models"], { env, timeoutMs: TOOL_TIMEOUT_MS });
      if (out.code !== 0) throw new Error(`${cursorBin} --list-models failed: ${out.stderr.trim() || `exit ${out.code}`}`);
      return out.stdout.split("\n").map((l) => l.trim()).filter((l) => l && !/^(available|tip|loading)/i.test(l))
        .map((l) => { const [id, ...label] = l.split(/\s+-\s+/); return label.length ? { id, label: label.join(" - ") } : { id }; });
    },

    async listCommands() { return []; },

    /**
     * A session the runner restored after a restart has no handle and lost its in-memory sandbox claim. This names its
     * sandbox again and rebuilds the claim, so that closing it (release) syncs its edits back and frees the sandbox.
     */
    restore(record, ctx, env = {}) {
      if (record?.place !== "openshell" || record.status === "ended" || !record.address || restored.has(record.address)) return;
      const name = sandboxOf(record);
      claim(name, record.cwd);
      restored.set(record.address, { sessionId: record.nativeId, sandbox: name, cwd: record.cwd, env: { ...env, ...OWNED }, ctx, approvals: new Map(), closed: false, project: record.project, owned: ownerOf(record) });
    },

    /** Lands a restored session's work, as its live handle's syncBack does. */
    syncBack(record, log, opts) {
      const env = { ...envOf, ...OWNED };
      return syncBackWork({
        openshell: openshellBin, env, exec: makeExec(openshellBin, env), sandbox: sandboxOf(record), cwd: record.cwd,
        log, landing: { label: "cursor", trailer: "Assisted-by: Cursor:cursor-agent" }, stopping: () => suspended, ...opts,
      });
    },

    /** Ends a restored session that never resumed: copies its edits back and deletes the sandbox when no other session holds it. */
    async release(record, _log, opts) {
      const session = restored.get(record?.address);
      if (!session) return true;
      restored.delete(record.address);
      session.closed = true;
      return closeSandbox(session, opts?.tell);
    },

    /** A runner start replaces the policy on the project sandboxes that already exist, so a deploy reaches idle ones too. */
    async reapplyPolicy(projects) {
      const names = projects.map((project) => sandboxNameFor(project));
      if (!names.length) return;
      if (!policyPath) {
        policyPath = writePolicy(cursorTree);
        policyDir = policyPath && dirname(policyPath);
      }
      if (!policyPath) return;
      await refreshSandboxPolicies({ openshell: openshellBin, env: envOf, names, policy: policyPath });
    },
    /** The runner is stopping: killed CLIs keep their sandboxes, so restored sessions resume without a rebuild. */
    suspend() { suspended = true; },

    async shutdown() {
      const exits = [...connections].map((conn) => conn.closed);
      for (const conn of connections) conn.kill();
      connections.clear();
      // A killed CLI's exit starts its session's release; wait for the exits, then for every release.
      let timer;
      const cap = new Promise((resolve) => { timer = setTimeout(resolve, SHUTDOWN_EXIT_WAIT_MS); });
      await Promise.race([Promise.allSettled(exits), cap]);
      clearTimeout(timer);
      await Promise.allSettled([...releasing]);
      dropPolicy();
    },
  };
}

// The directory a Cursor CLI install lives in: `~/.local/bin/agent` is a symlink into
// `~/.local/share/cursor-agent/versions/<v>/`, which holds the CLI and its bundled node.
export function treeOf(bin, path = "") {
  if (!bin) return "";
  const found = bin.includes("/") ? bin : findExecutable(bin, path);
  if (!found) return "";
  let real = found;
  try { real = realpathSync(found); } catch { return ""; }
  const dir = dirname(real);
  // Only the real layout counts: a lone binary (a test fake, a wrapper on PATH) has no tree to upload.
  return existsSync(join(dir, "node")) ? dir : "";
}
