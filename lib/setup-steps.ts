/**
 * The steps of `temmo setup` that reach past its own services: Postgres in Docker, the OpenShell installer and phone
 * access over Tailscale. The last two change the machine only after a yes on a terminal.
 */
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { KeyInput } from "./afk-cli.ts";
import { installedServices } from "./names.ts";
import { OPENSHELL_INSTALL, OPENSHELL_NEEDS } from "./openshell-install.ts";
import { askYesNo, phone } from "./phone.ts";
import { originFromKey, planServe, serveStatus, tailscaleState } from "./phone-serve.ts";
import { piMissing, piVersionProblem } from "./pi.ts";
import { pgPasswordFile, pgReachable, postgresCommand } from "./postgres.ts";
import { DOCKER_ACCESS, DOCKER_INSTALL, dockerRefused } from "./setup-prereqs.ts";
import { type Part, type Run, type ServiceContext, type Which, POSTGRES_UP, WITHOUT_SANDBOX, checkSandbox, sandboxReport } from "./setup-services.ts";
import { uiOriginSetting } from "./ui-origin.ts";

type Env = NodeJS.ProcessEnv;
type Out = NodeJS.WritableStream;
type Say = (line: string) => void;
export type SetupInput = KeyInput;
interface Machine { env: Env; run: Run; which: Which; say: Say }

const PG_START_MS = 30_000;
const GATEWAY_START_MS = 30_000;
const UI_RESTART_MS = 60_000;
const POLL_MS = 500;

/** Whether setup can ask: a person sees the question and can type the answer. */
export function isTerminal(stdin: KeyInput, out: Out): boolean {
  return Boolean(stdin.isTTY && (out as NodeJS.WriteStream).isTTY);
}

/** Runs a command on this terminal so that Ctrl-C, at a password prompt say, ends only that command and not setup. */
export async function keepThroughInterrupt<T>(command: () => T): Promise<T> {
  const stay = () => {};
  process.on("SIGINT", stay);
  try { return command(); }
  // Node delivers a signal that arrived during spawnSync on a later turn of the event loop.
  finally { await delay(50); process.off("SIGINT", stay); }
}

async function until(done: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!await done()) {
    if (Date.now() >= deadline) return false;
    await delay(POLL_MS);
  }
  return true;
}

/** Starts Temmo's Postgres when none is configured and none answers; says whether it is up, and if not the fix. */
export async function startPostgres({ env, run, which, say }: Machine): Promise<{ up: boolean; fix?: string }> {
  const external = Boolean(env.TEMMO_PG_HOST || env.TEMMO_PG_PORT);
  if (await pgReachable(env)) {
    if (external || fs.existsSync(pgPasswordFile(env))) { say("postgres: running"); return { up: true }; }
    say(`postgres: another server uses 127.0.0.1:5432, the port of Temmo's own Postgres (${pgPasswordFile(env)} does not exist)`);
    return { up: false, fix: "stop the other server on port 5432" };
  }
  if (external) { say("postgres: the server named by TEMMO_PG_HOST or TEMMO_PG_PORT does not answer"); return { up: false }; }
  if (!which("docker", env)) { say("postgres: not started; it needs Docker"); return { up: false, fix: DOCKER_INSTALL }; }
  say("postgres: starting it in Docker; the first run downloads its image");
  let refused = false;
  const code = postgresCommand(["up"], { env, run: (cmd, args) => {
    const r = run(cmd, args, { env });
    refused = r.code !== 0 && dockerRefused(r.stderr);
    return r;
  } });
  if (code === 0 && await until(() => pgReachable(env), PG_START_MS)) { say("postgres: running"); return { up: true }; }
  say(code === 0 ? "postgres: started, but it does not answer" : "postgres: Docker could not start it");
  return { up: false, fix: refused ? DOCKER_ACCESS : POSTGRES_UP };
}

/** Offers OpenShell's own installer, runs it on the terminal after a yes, and checks the sandbox again. */
export async function installSandbox({ ctx, runner, missing, out, stdin, say }: { ctx: ServiceContext; runner: Part; missing: Part; out: Out; stdin: KeyInput; say: Say }): Promise<Part> {
  const { env, run, which } = ctx;
  if (!which("docker", env) && !which("podman", env)) { say(sandboxReport(missing)); return missing; }
  say(`
Sandbox (recommended): OpenShell runs the sessions you start from the phone in a sandbox, not as you with your full access.
  This runs NVIDIA's installer. ${OPENSHELL_NEEDS}
    ${OPENSHELL_INSTALL}`);
  const skipped = (why: string) => say(`sandbox: ${why}\n${WITHOUT_SANDBOX}\n  To install it later, rerun setup or run:\n    ${OPENSHELL_INSTALL}`);
  if (!await askYesNo("Install OpenShell now?", out, stdin)) {
    skipped("not installed");
    return { works: false, note: missing.note };
  }
  const { code } = await keepThroughInterrupt(() => run("sh", ["-c", OPENSHELL_INSTALL], { stdio: "inherit", env }));
  let sandbox = checkSandbox(ctx, runner);
  // The pipe reports only sh's exit code, so a failed download shows as a missing openshell.
  if (sandbox.fix === OPENSHELL_INSTALL) {
    skipped(code === 0 ? "the installer ended, but openshell is not installed" : `the installer failed (exit ${code})`);
    return sandbox;
  }
  if (!sandbox.works) {
    say("sandbox: waiting for OpenShell to start");
    await until(() => (sandbox = checkSandbox(ctx, runner)).works, GATEWAY_START_MS);
  }
  say(sandboxReport(sandbox));
  return sandbox;
}

// White on black whatever the terminal's colours: many cameras read no inverted code.
async function qr(url: string): Promise<string> {
  const { renderUnicodeCompact } = await import("uqr");
  return renderUnicodeCompact(url, { border: 2 }).split("\n").map((line) => `  \x1b[97;40m${line}\x1b[0m`).join("\n");
}

/** Turns on phone access over Tailscale after a yes, and shows the address with a QR code; otherwise names the one next step. */
export async function phoneAccess({ env: base, uiUrl, uiWorks, uiAnswers, run, which, out, stdin, say }: Machine & { uiUrl: string; uiWorks: boolean; uiAnswers: (url: string) => Promise<boolean>; out: Out; stdin: KeyInput }): Promise<{ part: Part; next: string }> {
  const env = { ...base, TEMMO_UI_PORT: new URL(uiUrl).port };
  const off = (note: string, next: string) => { say(`phone: ${note}`); return { part: { works: false, note }, next }; };
  say("");
  if (!uiWorks) return off("not set up. It needs the web app", "rerun setup once the web app runs");
  const bin = which("tailscale", env);
  if (!bin) return off("not set up. Tailscale is not installed", "install Tailscale on this machine and your phone (https://tailscale.com/download), sign both in to one tailnet, then rerun setup");
  const state = tailscaleState(run, bin);
  if (!state.ready) return off(`not set up. ${state.detail}`, "sign in with: tailscale up\n             then rerun setup");
  if (!state.origin) return off("not set up. This machine has no MagicDNS name", "turn on MagicDNS in the Tailscale admin console, then rerun setup");
  const plan = planServe(serveStatus(run, bin).document, Number(env.TEMMO_UI_PORT), state.host);
  const stored = uiOriginSetting(env);
  if (!(plan.entry && !plan.blockers.length && stored === originFromKey(plan.entry.hostPort))) {
    say("Phone access: only devices signed in to your tailnet can open the app, never the public internet.");
    if (await phone([], { env, out, err: out, stdin, run, which, callerRestarts: true }) !== 0) return off("not turned on", `open ${uiUrl} on this machine; rerun setup to turn on phone access`);
    const unit = installedServices(env, ["ui"])[0];
    const restarted = which("systemctl", env) && run("systemctl", ["--user", "restart", unit]).code === 0;
    if (!restarted || !await until(() => uiAnswers(uiUrl), UI_RESTART_MS)) return off("turned on, but the web app must restart to use it", `restart the web app: systemctl --user restart ${unit}`);
    say(`phone: restarted ${unit}, so the app accepts that address`);
  }
  const origin = uiOriginSetting(env);
  say(`phone: on, at ${origin}\n\n${await qr(origin)}\n`);
  return { part: { works: true, note: "on" }, next: `on your phone, signed in to the same tailnet, scan the code or open ${origin}` };
}

// pi installs nothing: the runner loads lib/pi-extension.mjs with -e and pi's built-in MCP serves the tools (docs/pi.md).
export function piNote(installed: boolean, run: Run): string {
  if (!installed) return piMissing();
  const r = run("pi", ["--version"], { env: { PI_OFFLINE: "1" } });
  return piVersionProblem(`${r.stdout}\n${r.stderr}`) || "nothing to install; the runner loads the temmo extension with -e and pi's built-in MCP serves the tools";
}
