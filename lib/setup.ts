/**
 * `temmo setup`: names missing prerequisites, starts Postgres, writes defaults.json with a bus token, installs the local
 * message bus and every detected harness plugin, the session runner and the UI user service, then OpenShell and phone
 * access (each after a yes; without a terminal it prints the steps) and a summary. Reruns skip finished steps.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { productionDistDir } from "./ui-build-output.ts";
import { configDir, listProjects } from "./config.ts";
import { notForeign } from "./harness.ts";
import { ensureOperatorToken, operatorTokenFile } from "./operator-token.ts";
import { pgReachable } from "./postgres.ts";
import { holdTurns, inFlight, releaseTurns, runnerUnitNote } from "./deploy-tree.ts";
import { legacyUnitsInstalled, migrateDirs, migrateRepoDirs, migrateUnits } from "./rename-migration.ts";
import { installedServices, unitsDir } from "./names.ts";
import { readJson } from "./store.ts";
import { NPM_LOCK, appCurrent, appDir, installApp } from "./npm-app.ts";
import { PLUGIN_COPY_MAX_BYTES, packPluginCopy, pluginUpdateCommands } from "./plugin-copy.ts";

export { PLUGIN_COPY_MAX_BYTES, packPluginCopy };
import { type Harness, HARNESSES, defaultRun, defaultWhich, missingPrerequisites } from "./setup-prereqs.ts";
import { type SetupInput, installSandbox, isTerminal, keepThroughInterrupt, phoneAccess, piNote, startPostgres } from "./setup-steps.ts";
import { type Part, type Run, type ServiceContext, type Which, busAnswers, checkSandbox, ensureService, lingerNote, runnerAnswers, runnerUnit, sandboxReport, servicePath, summary, uiAnswers, unitWord } from "./setup-services.ts";
import { OPENSHELL_INSTALL } from "./openshell-install.ts";
import { installCommand } from "./temmo-command.ts";
import { hasLogin, loginNeed } from "./agent-login.ts";
import { installCursorPlugin, packageRoot } from "./install-cursor.ts";
import { installOpenCode } from "./install-opencode.ts";

export { type Harness, HARNESSES, defaultRun, defaultWhich };

interface Defaults { url?: string; tokenFile?: string; peers?: string }
interface Flags { port?: string; "no-ui"?: boolean; "no-runner"?: boolean; agent?: string[]; force?: boolean }
interface SetupOptions { env?: NodeJS.ProcessEnv; home?: string; out?: NodeJS.WritableStream; stdin?: SetupInput; run?: Run; which?: Which; root?: string; turns?: (env: NodeJS.ProcessEnv) => Promise<string[]>; answers?: Partial<Answers> }
/** The live checks behind "running", injectable for tests. */
interface Answers { bus: typeof busAnswers; runner: typeof runnerAnswers; ui: typeof uiAnswers }

const BUS_PORT = 8794;
// Long enough for one service restart; a setup that dies in between leaves no lasting hold.
const HOLD_MS = 120_000;
const UI_PORT = 8795;
export const UI_URL = `http://127.0.0.1:${UI_PORT}`;
// Set for the setup that runs from a fresh copy, so it restarts services still running the replaced one.
const COPIED_ENV = "TEMMO_SETUP_COPIED";
// Claude and Codex copy their marketplace folder; a checkout with worktrees once made a 42 GB plugin cache.
const SHARE_DIR = [".local", "share", "temmo"];
const OPTIONS = { port: { type: "string" }, "no-ui": { type: "boolean" }, "no-runner": { type: "boolean" }, agent: { type: "string", multiple: true }, force: { type: "boolean" } } as const;
/** Whether one harness's CLI is installed: its binary, or else the fallback name older installs use. */
export function installedHarness(h: Harness, env: NodeJS.ProcessEnv, which: Which): string {
  return notForeign(which(h.bin, env) || (h.fallback ? which(h.fallback, env) : ""), env);
}

function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

// A bus token: tk_ plus 29 lowercase alphanumerics, the shape older ntfy tokens had.
function busToken(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(29);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `tk_${out}`;
}

function busUnit(root: string, port: number): string {
  // No start limit: a bus that exits while Postgres restarts keeps retrying every RestartSec until Postgres is back.
  return `[Unit]
Description=Temmo message bus
StartLimitIntervalSec=0

[Service]
ExecStart=${process.execPath} ${path.join(root, "scripts", "temmo-bus.mjs")}
Environment=TEMMO_BUS_PORT=${port}
Restart=on-failure
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
`;
}

// Codex VS Code loads a plugin's hooks and skills but not its mcpServers, so an interactive Codex
// gets no bus tools from the plugin alone. config.toml mcp_servers load in every Codex surface, and
// Codex keys servers by name, so these coexist with the plugin's and the runner's -c declarations.
export const CODEX_FRAGMENT_BEGIN = "# BEGIN TEMMO MANAGED CODEX CONFIG FRAGMENT";
export const CODEX_FRAGMENT_END = "# END TEMMO MANAGED CODEX CONFIG FRAGMENT";
// The fragment an install from before the rename wrote ([mcp_servers.ai-collab]); replaced by ours.
const LEGACY_FRAGMENT_BEGIN = "# BEGIN AI-COLLAB MANAGED CODEX CONFIG FRAGMENT";
const LEGACY_FRAGMENT_END = "# END AI-COLLAB MANAGED CODEX CONFIG FRAGMENT";

function codexMcpFragment(pluginDir: string): string {
  const script = (name: string) => JSON.stringify(path.join(pluginDir, "scripts", `${name}-mcp.mjs`));
  return [
    CODEX_FRAGMENT_BEGIN,
    "[mcp_servers.temmo]",
    'command = "node"',
    `args = [${script("temmo")}, "codex"]`,
    "",
    "[mcp_servers.temmo-code]",
    'command = "node"',
    `args = [${script("temmo-code")}, "codex"]`,
    "tool_timeout_sec = 150",
    CODEX_FRAGMENT_END,
  ].join("\n");
}

/** Write or refresh the managed mcp_servers fragment in a Codex config.toml; says what changed. */
export function ensureCodexMcpServers(file: string, pluginDir: string): "added" | "updated" | "kept" {
  const fragment = codexMcpFragment(pluginDir);
  let existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const oldBegin = existing.indexOf(LEGACY_FRAGMENT_BEGIN);
  const oldEnd = existing.indexOf(LEGACY_FRAGMENT_END);
  let dropped = false;
  if (oldBegin >= 0 && oldEnd > oldBegin) {
    existing = existing.slice(0, oldBegin) + existing.slice(oldEnd + LEGACY_FRAGMENT_END.length).replace(/^\n+/, "");
    dropped = true;
  }
  const begin = existing.indexOf(CODEX_FRAGMENT_BEGIN);
  const end = existing.indexOf(CODEX_FRAGMENT_END);
  let next: string;
  let action: "added" | "updated" | "kept";
  if (begin >= 0 && end > begin) {
    const stop = end + CODEX_FRAGMENT_END.length;
    if (existing.slice(begin, stop) === fragment && !dropped) return "kept";
    next = existing.slice(0, begin) + fragment + existing.slice(stop);
    action = "updated";
  } else {
    const sep = existing.trim() ? (existing.endsWith("\n") ? "\n" : "\n\n") : "";
    next = `${existing}${sep}${fragment}\n`;
    action = dropped ? "updated" : "added";
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return action;
}

// The Claude plugin and marketplace an install from before the rename added; both plugins would run every hook.
const LEGACY_CLAUDE_PLUGIN = "ai-collab@ai-collab";
const LEGACY_MARKETPLACE = "ai-collab";

/** Whether a harness's plugin record still names the old ai-collab plugin or marketplace (a quoted key). */
function legacyRecorded(...files: string[]): boolean {
  return files.some((file) => { try { return fs.readFileSync(file, "utf8").includes(`"${LEGACY_MARKETPLACE}`); } catch { return false; } });
}

/** Uninstalls the old ai-collab Claude plugin and its marketplace when Claude still records them; says what it did. */
function removeLegacyClaudePlugin({ home, env, run }: { home: string; env: NodeJS.ProcessEnv; run: Run }): string {
  const plugins = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "plugins");
  if (!legacyRecorded(path.join(plugins, "installed_plugins.json"), path.join(plugins, "known_marketplaces.json"))) return "";
  const failed: string[] = [];
  for (const args of [["plugin", "uninstall", LEGACY_CLAUDE_PLUGIN], ["plugin", "marketplace", "remove", LEGACY_MARKETPLACE]]) {
    const r = run("claude", args);
    if (r.code !== 0 && !/not (found|installed)/i.test(r.stderr + r.stdout)) failed.push(`claude ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  return failed.length ? failed.join("; ") : "removed the old ai-collab plugin";
}

function installPlugin(peer: string, { root, home, env, run }: { root: string; home: string; env: NodeJS.ProcessEnv; run: Run }): string {
  const url = new URL("../package.json", import.meta.url).href;
  if (peer === "claude" || peer === "codex") {
    let copy;
    try { copy = packPluginCopy(root, path.join(home, ...SHARE_DIR, `${peer}-plugin`)).dest; }
    catch (error) { return `plugin copy failed: ${(error as Error).message}`; }
    root = copy;
  }
  if (peer === "claude") {
    for (const args of [["plugin", "marketplace", "add", root], ["plugin", "install", "temmo@temmo"]]) {
      const r = run("claude", args);
      if (r.code !== 0 && !/already/i.test(r.stderr + r.stdout)) return `claude ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`;
    }
    // "already installed" leaves the old version recorded; update moves it to the refreshed copy.
    for (const args of pluginUpdateCommands("claude")) {
      const r = run("claude", args);
      if (r.code !== 0) return `claude ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`;
    }
    return removeLegacyClaudePlugin({ home, env, run });
  }
  if (peer === "codex") {
    for (const args of [["plugin", "marketplace", "add", root], ["plugin", "add", "temmo@temmo"]]) {
      const r = run("codex", args);
      if (r.code !== 0 && !/already/i.test(r.stderr + r.stdout)) return `codex ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`;
    }
    let note = "restart Codex and trust the hooks in /hooks";
    if (legacyRecorded(path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml"))) note += "; remove the old ai-collab plugin in Codex's /plugins";
    try {
      const wrote = ensureCodexMcpServers(path.join(home, ".codex", "config.toml"), root);
      if (wrote !== "kept") note += `; mcp_servers ${wrote} in config.toml`;
    } catch (error) {
      note += `; config.toml mcp_servers failed: ${(error as Error).message}`;
    }
    return note;
  }
  if (peer === "cursor") {
    const r = installCursorPlugin({ home, importMetaUrl: url, copy: true });
    return r.ok ? "restart running Cursor sessions" : `failed: ${r.message}`;
  }
  const r = installOpenCode({ home, env, importMetaUrl: url });
  return r.ok === false ? `failed: ${r.message}` : "restart OpenCode";
}

function uiUnit(root: string, env: NodeJS.ProcessEnv): string {
  const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
  return `[Unit]
Description=Temmo UI

[Service]
WorkingDirectory=${root}
Environment=NODE_ENV=production
Environment=${unitWord(`PATH=${servicePath(env)}`)}
# Environment=TEMMO_UI_ORIGIN=https://<host>.<tailnet>.ts.net
ExecStart=${process.execPath} ${next} start ${path.join(root, "web")} -H 127.0.0.1 -p ${UI_PORT}
Restart=on-failure
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
`;
}

// Builds the UI when this copy has no build; returns why it failed, or "".
function buildUi(root: string, run: Run, say: (line: string) => void): string {
  if (fs.existsSync(path.join(root, "web", productionDistDir(path.join(root, "web")), "BUILD_ID"))) return "";
  say("ui: building the web app; this takes a minute or more");
  const r = run(process.execPath, [path.join(root, "deploy", "build-ui.mjs")], { cwd: root, env: { NO_COLOR: "1" } });
  if (r.code === 0) return "";
  // Next names the cause first and ends with its own stack.
  const lines = `${r.stderr}\n${r.stdout}`.split("\n").map((line) => line.trim()).filter(Boolean);
  const cause = lines.find((line) => /can't resolve|type error:/i.test(line)) ?? lines.find((line) => /\berror\b/i.test(line));
  return `build failed: ${cause ?? lines.at(-1) ?? `exit ${r.code}`}`;
}

// Points units an older `npm install -g` wrote at app: the global package no longer holds what the services import.
function repointUnits(root: string, app: string, env: NodeJS.ProcessEnv, { run, say }: { run: Run; say: (line: string) => void }): void {
  let moved = false;
  for (const name of installedServices(env, ["bus", "runner", "ui"])) {
    const unit = path.join(unitsDir(env), `${name}.service`);
    if (!fs.existsSync(unit)) continue;
    const text = fs.readFileSync(unit, "utf8");
    if (!text.includes(`${root}/`)) continue;
    fs.writeFileSync(unit, text.replaceAll(`${root}/`, `${app}/`).replaceAll(`WorkingDirectory=${root}\n`, `WorkingDirectory=${app}\n`));
    say(`install: ${unit} now runs ${app}`);
    moved = true;
  }
  if (moved) run("systemctl", ["--user", "daemon-reload"]);
}

// Installs the package in its own folder and reruns setup from there.
async function relocate(root: string, home: string, env: NodeJS.ProcessEnv, argv: string[], { run, say }: { run: Run; say: (line: string) => void }): Promise<number> {
  const app = appDir(home);
  if (!appCurrent(root, app)) {
    say(`install: copying temmo to ${app} and installing its dependencies`);
    const failed = installApp(root, app, run);
    if (failed) { say(`install: ${failed}`); return 1; }
  }
  repointUnits(root, app, env, { run, say });
  return (await keepThroughInterrupt(() => run(process.execPath, [path.join(app, "scripts", "temmo.mjs"), "setup", ...argv], { stdio: "inherit", env: { [COPIED_ENV]: "1" } }))).code;
}

/** The harnesses to install: --agent names (comma or repeated), else every one on PATH; throws on an unknown name. */
function chosenHarnesses(agents: string[] | undefined, env: NodeJS.ProcessEnv, which: Which): Harness[] {
  if (!agents?.length) return HARNESSES.filter(h => installedHarness(h, env, which));
  const names = agents.flatMap(a => a.split(",")).map(a => a.trim().toLowerCase()).filter(Boolean);
  const unknown = names.filter(n => !HARNESSES.some(h => h.peer === n));
  if (unknown.length) throw new Error(`unknown --agent ${unknown.join(", ")}; pick from ${HARNESSES.map(h => h.peer).join(", ")}`);
  return HARNESSES.filter(h => names.includes(h.peer));
}

/** Runs setup and returns an exit code; run, which and root are injectable for tests. */
export async function setup(argv: string[] = [], { env = process.env, home = env.HOME || os.homedir(), out = process.stdout, stdin, run = defaultRun, which = defaultWhich, root = packageRoot(import.meta.url) as string, turns = inFlight, answers = {} }: SetupOptions = {}): Promise<number> {
  const say = (line: string) => out.write(`${line}\n`);
  let flags: Flags;
  try { flags = parseArgs({ args: argv, options: OPTIONS, strict: true }).values; } catch (err) { say(`setup: ${(err as Error).message}`); return 2; }
  const ask = stdin && isTerminal(stdin, out) ? stdin : null;
  if (!env[COPIED_ENV]) {
    const missing = missingPrerequisites({ env, run, which, needsDocker: !await pgReachable(env) });
    if (missing.length) say(["Missing on this machine:", ...missing.map((line) => `  - ${line}`), "Setup does the rest now; rerun it once these are installed.", ""].join("\n"));
  }
  // The rename stops the old units before it moves their dirs: a running service could recreate an old dir between the
  // move and its symlink and split the state. It runs before the npx relocation, which then lands in the new share dir.
  const homeEnv = { ...env, HOME: home };
  if (legacyUnitsInstalled(homeEnv) && which("systemctl", env)) {
    // Stopping the old runner kills its agents mid-turn, so the rename waits for an idle runner.
    const busy = flags.force ? [] : await turns(homeEnv);
    if (busy.length) say(`rename: ${busy.length} runner turn(s) in flight (${busy.join(", ")}); the old units and dirs stay until a rerun when idle, or --force`);
    else for (const note of migrateUnits({ env: homeEnv, run, beforeStart: () => migrateDirs(homeEnv) })) say(`rename: ${note}`);
  } else for (const note of migrateDirs(homeEnv)) say(`rename: ${note}`);
  // Each joined repo's .ai-collab folder; a session reads through the link it leaves, so the runner need not be idle.
  for (const note of migrateRepoDirs(listProjects(homeEnv).map((project) => String(project.root)), run)) say(`rename: ${note}`);
  if (root.split(path.sep).includes("_npx") || fs.existsSync(path.join(root, NPM_LOCK))) return relocate(root, home, homeEnv, argv, { run, say });
  let found;
  try { found = chosenHarnesses(flags.agent, env, which); } catch (err) { say(`setup: ${(err as Error).message}`); return 2; }
  const defaultsFile = path.join(configDir({ ...env, HOME: home }), "defaults.json");
  let defaults = readJson<Defaults>(defaultsFile);

  const { bus: askBus, runner: askRunner, ui: askUi } = { bus: busAnswers, runner: runnerAnswers, ui: uiAnswers, ...answers };
  const pg = await startPostgres({ env: homeEnv, run, which, say });
  const ctx: ServiceContext = { env: homeEnv, root, run, which, pgUp: pg.up, pgFix: pg.fix, upgrade: env[COPIED_ENV] ? {
    hold: async () => { if (flags.force) return []; await holdTurns(homeEnv, HOLD_MS); return turns(homeEnv); },
    release: () => releaseTurns(homeEnv),
  } : null };
  const busService = (url: string, tokenFile: string, port: number) => ensureService({
    role: "bus", text: () => busUnit(root, port), manual: `run \`node ${path.join(root, "scripts", "temmo-bus.mjs")}\` in the background`, where: url, answers: () => askBus(url, tokenFile),
  }, ctx);
  const parts: [string, Part][] = [];
  let bus: Part;
  if (defaults?.url && defaults?.tokenFile) {
    const { url, tokenFile } = defaults;
    if (fs.existsSync(path.join(unitsDir(homeEnv), `${installedServices(homeEnv, ["bus"])[0]}.service`))) bus = await busService(url, tokenFile, BUS_PORT);
    else {
      const works = await askBus(url, tokenFile);
      // Settings that setup wrote outlive an uninstall, so the local bus they name comes back.
      const ours = tokenFile === path.join(path.dirname(defaultsFile), "bus-token") && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url);
      bus = !works && ours ? await busService(url, tokenFile, Number(new URL(url).port))
        : { works, note: works ? "running" : "it does not answer", fix: `start the server at ${url}` };
    }
    say(`bus: using ${url} from ${defaultsFile}; ${bus.note}`);
  } else {
    const port = Number(flags.port) || BUS_PORT;
    const token = busToken();
    const tokenFile = path.join(path.dirname(defaultsFile), "bus-token");
    writePrivate(tokenFile, `${token}\n`);
    defaults = { url: `http://127.0.0.1:${port}`, tokenFile, peers: found.map(h => h.peer).join(",") };
    writePrivate(defaultsFile, `${JSON.stringify(defaults, null, 2)}\n`);
    bus = await busService(defaults.url as string, tokenFile, port);
    say(`bus: ${bus.note}; token in ${tokenFile}`);
  }
  parts.push(["message bus", bus]);
  // The UI server's own credential; agents never get it (docs/security.md#operator-verified-messages).
  ensureOperatorToken({ ...env, HOME: home });
  say(`operator token: ${operatorTokenFile({ ...env, HOME: home })} (read only by the UI server)`);
  say("projects: every git repo joins under its folder name; add an empty .temmo-off file to keep a repo out");

  if (!found.length) say("harnesses: none found on PATH (claude, codex, agent, opencode, pi); pick with --agent claude,cursor");
  const signedOut: string[] = [];
  for (const h of found) {
    // Claude Code and Codex install through their CLI; Cursor and OpenCode plugins are plain files.
    if ((h.peer === "claude" || h.peer === "codex") && !installedHarness(h, env, which)) { say(`${h.peer}: ${h.bin} not found on PATH; install it, then rerun`); continue; }
    if (h.peer === "pi") { say(`pi: ${piNote(Boolean(installedHarness(h, env, which)), run)}`); continue; }
    const note = installPlugin(h.peer, { root, home, env, run });
    const login = await hasLogin(h.peer, homeEnv) === false ? loginNeed(h.peer, { env: homeEnv }).command as string : "";
    if (login) signedOut.push(login);
    say(`${h.peer}: ${note.startsWith("failed") || note.includes(" failed") ? note : `installed${note ? `; ${note}` : ""}`}${login ? `; not signed in, so it cannot work yet: run ${login}` : ""}`);
  }

  if (!found.some((h) => installedHarness(h, env, which))) parts.push(["agents", { works: false, note: "no agent CLI found on PATH", fix: "install one of claude, codex, agent (Cursor), opencode" }]);
  else if (signedOut.length === found.length) parts.push(["agents", { works: false, note: "none is signed in", fix: signedOut[0] }]);

  const runner: Part = flags["no-runner"]
    ? { works: await askRunner(homeEnv), note: "skipped by --no-runner; most sessions cannot start from the phone" }
    : await ensureService({ role: "runner", text: () => runnerUnit(root, homeEnv), manual: `run \`node ${path.join(root, "runner", "main.mjs")}\` in the background`, answers: () => askRunner(homeEnv), adopt: true }, ctx);
  for (const note of [runner.note, runnerUnitNote(homeEnv)]) if (note) say(`runner: ${note}`);
  parts.push(["session runner", runner]);

  let uiBuild = "";
  // A replaced copy has no UI build, so an installed UI is kept working even with --no-ui.
  const hasUi = fs.existsSync(path.join(unitsDir(homeEnv), `${installedServices(homeEnv, ["ui"])[0]}.service`));
  if (!flags["no-ui"] || (ctx.upgrade && hasUi)) {
    const ui = await ensureService({ role: "ui", text: () => uiUnit(root, homeEnv), manual: `run \`npm run build && npm run ui\` in ${root}`, where: UI_URL, answers: () => askUi(UI_URL), prepare: () => (uiBuild = buildUi(root, run, say)), adopt: true }, ctx);
    say(`ui: ${ui.note}`);
    parts.push(["web app", ui]);
  }

  if (root === appDir(home)) say(installCommand({ env, home }));
  const linger = lingerNote(ctx);
  if (linger) say(linger);

  let sandbox: Part = flags["no-runner"] && !runner.works ? { works: false, note: "not set up. It needs the session runner" } : checkSandbox(ctx, runner);
  if (ask && sandbox.fix === OPENSHELL_INSTALL) sandbox = await installSandbox({ ctx, runner, missing: sandbox, out, stdin: ask, say });
  else say(sandboxReport(sandbox));
  parts.push(["sandbox", sandbox]);
  let next = `open ${UI_URL} and follow the phone steps above`;
  // Without the app the phone steps lead nowhere; --no-ui skips the app, so it skips the steps too.
  if (ask && !flags["no-ui"]) {
    const phone = await phoneAccess({ env: homeEnv, uiUrl: UI_URL, uiWorks: parts.some(([name, part]) => name === "web app" && part.works), uiAnswers: askUi, run, which, out, stdin: ask, say });
    parts.push(["phone access", phone.part]);
    next = phone.next;
  } else if (!uiBuild && !flags["no-ui"]) say(`
Phone access (setup changes nothing on your network):
  1. Install Tailscale on this machine and your phone, both signed in to one tailnet.
  2. tailscale serve --bg --https=443 ${UI_URL}
  3. Set TEMMO_UI_ORIGIN to the printed https URL in ~/.config/systemd/user/temmo-ui.service,
     then: systemctl --user restart temmo-ui
  4. Open that URL on your phone and add it to the home screen.`);
  // The app stays empty until an agent has run once in a git repo (auto-projects in lib/config.ts).
  const first = listProjects(env).length ? "" : "start an agent in a git repo, so the app has a project, then ";
  say(summary(parts, flags["no-ui"] ? `${first}rerun setup without --no-ui when you want the phone UI` : `${first}${next}`));
  return uiBuild ? 1 : 0;
}
