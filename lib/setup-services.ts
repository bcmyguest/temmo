/**
 * What `temmo setup` does with the three user services and OpenShell: writes a missing unit, starts it, and says
 * "running" only after the service itself answers. OpenShell is only checked here; lib/setup-steps.ts installs it after a yes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hostStartsAllowed, startPlaceSetting, stateDir } from "./config.ts";
import { type ServiceRole, installedServices, unitsDir } from "./names.ts";
import { OPENSHELL_INSTALL, OPENSHELL_NEEDS } from "./openshell-install.ts";
import { runnerRequest, runnerSocket } from "./runner-request.ts";
import { parseSandboxList } from "./sandbox.ts";
import { GATEWAY_UNIT, gatewayFix, vmGatewayDown } from "./sandbox-gateway.ts";
import { VM_GATEWAY_UNIT, VM_LAUNCHER, vmSandboxes } from "./sandbox-driver.ts";

type Env = NodeJS.ProcessEnv;
export interface RunResult { code: number; stdout: string; stderr: string }
export interface RunOptions { env?: Env; cwd?: string; stdio?: "inherit"; timeout?: number }
export type Run = (cmd: string, args: string[], opts?: RunOptions) => RunResult;
export type Which = (bin: string, env: Env) => string;
/** One line of the setup report: what happened, whether the part works now, and if not the command that fixes it, with its lead-in. */
export interface Part { note: string; works: boolean; fix?: string; lead?: string }
export interface Upgrade {
  /** Stops new turns and returns the running ones, which forbid a restart; [] when none run. */
  hold: () => Promise<string[]>;
  /** Lifts the hold. */
  release: () => Promise<void>;
}
export interface ServiceContext {
  env: Env; root: string; run: Run; which: Which;
  /** Whether Postgres answers; the bus and the runner exit without it and retry until it does. */
  pgUp: boolean;
  /** The fix when Postgres is down; POSTGRES_UP when absent. */
  pgFix?: string;
  /** Set when this run replaced the installed copy, whose services then restart. */
  upgrade: Upgrade | null;
}
interface Service { role: ServiceRole; text: () => string; manual: string; answers: () => Promise<boolean>; where?: string; prepare?: () => string; adopt?: boolean }

const PROBE_TIMEOUT_MS = 3000;
const START_TIMEOUT_MS = 60_000;
const NO_POSTGRES_TIMEOUT_MS = 5000;
const POLL_MS = 250;
const OPENSHELL_TIMEOUT_MS = 15_000;
export const POSTGRES_UP = "npx -p @temmo/cli@latest temmo postgres up";

/** The PATH a service gets: this shell's, without folders that npx or the login session deletes, then the usual ones. */
export function servicePath(env: Env, execPath = process.execPath): string {
  const usual = [path.dirname(execPath), path.join(String(env.HOME), ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"];
  const kept = String(env.PATH || "").split(path.delimiter).filter((dir) => path.isAbsolute(dir)
    && !/[\r\n]/.test(dir) && !dir.split(path.sep).includes("node_modules")
    && !(env.XDG_RUNTIME_DIR && dir.startsWith(`${env.XDG_RUNTIME_DIR}${path.sep}`)));
  return [...new Set([...kept, ...usual])].join(path.delimiter);
}

/** One word of a unit file: % doubled, and quoted when it holds a space, a quote or a backslash. */
export function unitWord(text: string): string {
  const word = text.replace(/%/g, "%%");
  return /[\s"'\\]/.test(word) ? `"${word.replace(/["\\]/g, "\\$&")}"` : word;
}

// ExecStart also expands $VAR.
const execWord = (text: string) => unitWord(text).replace(/\$/g, "$$$$");

/** The runner's user unit for this copy of temmo and this node. */
export function runnerUnit(root: string, env: Env): string {
  // No start limit: a runner that exits while Postgres is down retries until Postgres is back. KillMode: see deploy/temmo-runner.service.
  return `[Unit]
Description=Temmo session runner
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${root.replace(/%/g, "%%")}
Environment=NODE_ENV=production
Environment=${unitWord(`PATH=${servicePath(env)}`)}
ExecStart=${execWord(process.execPath)} ${execWord(path.join(root, "runner", "main.mjs"))}
Restart=on-failure
RestartSec=2
KillMode=mixed
TimeoutStopSec=15
UMask=0077

[Install]
WantedBy=default.target
`;
}

/** Whether the runner answers its health check on the control socket. */
export async function runnerAnswers(env: Env): Promise<boolean> {
  try {
    const reply = await runnerRequest("GET", "/v1/health", undefined, { socket: runnerSocket(env), timeoutMs: PROBE_TIMEOUT_MS });
    return reply.status === 200 && reply.body?.ok === true;
  } catch { return false; }
}

/** Whether the message bus answers a read with this token. */
export async function busAnswers(url: string, tokenFile: string): Promise<boolean> {
  try {
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    const reply = await fetch(`${url.replace(/\/+$/, "")}/temmo-setup-check/json?poll=1`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    await reply.arrayBuffer();
    return reply.ok;
  } catch { return false; }
}

/** Whether a Temmo UI answers at this URL. */
export async function uiAnswers(url: string): Promise<boolean> {
  try {
    const reply = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return reply.ok && "build" in (await reply.json() as object);
  } catch { return false; }
}

// Polls until the service answers; gives up at the deadline, or at once when systemd no longer runs it.
async function waitForAnswer(name: string, answers: () => Promise<boolean>, run: Run, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = run("systemctl", ["--user", "is-active", name]).stdout.trim();
    if (!["active", "activating", "reloading"].includes(state)) return false;
    if (state === "active" && await answers()) return true;
    if (Date.now() >= deadline) return false;
    await delay(POLL_MS);
  }
}

/** Installs and starts one user service, or checks the one already installed; an existing unit is never rewritten. */
export async function ensureService(service: Service, { env, root, run, which, pgUp, pgFix = POSTGRES_UP, upgrade }: ServiceContext): Promise<Part> {
  const { role, answers, prepare } = service;
  const name = installedServices(env, [role])[0];
  const unit = path.join(unitsDir(env), `${name}.service`);
  const where = service.where ? ` on ${service.where}` : "";
  const needsPg = role !== "ui" && !pgUp;
  const timeoutMs = needsPg ? NO_POSTGRES_TIMEOUT_MS : START_TIMEOUT_MS;
  const silent = (did: string, fix: string): Part => ({ works: false, note: `${did}, but it does not answer${needsPg ? ": Postgres is not running" : ""}`, fix: needsPg ? pgFix : fix });
  const restart = `systemctl --user restart ${name}`;
  const log = `journalctl --user -u ${name} -n 20`;
  if (fs.existsSync(unit)) {
    let did = `kept ${unit}`;
    let up: boolean | undefined;
    // A replaced copy leaves the old code running, and the UI without its build; a UI that is down may never have had one.
    const down = prepare !== undefined && !(await answers());
    if ((upgrade || down) && which("systemctl", env) && run("systemctl", ["--user", "show", "-p", "ExecStart", "--value", name]).stdout.includes(`${root}${path.sep}`)) {
      const failed = prepare?.();
      if (failed) return { works: false, note: `${did}; ${failed}`, fix: "rerun setup" };
      // Asked right before the restart: a turn may have started since setup began.
      const busy = role === "ui" ? [] : await upgrade?.hold() ?? [];
      try {
        if (busy.length) did += `; still on the old version while ${busy.length} turn(s) run: rerun setup when they end`;
        else {
          const r = run("systemctl", ["--user", down ? "restart" : "try-restart", name]);
          if (r.code !== 0) return { works: false, note: `${did}; restart failed: ${r.stderr.trim()}`, fix: restart };
          did += upgrade ? "; restarted on the new version" : "; restarted";
          up = await waitForAnswer(name, answers, run, timeoutMs);
        }
      } finally { if (role !== "ui") await upgrade?.release(); }
    }
    return up ?? await answers() ? { works: true, note: `${did}; running${where}` } : silent(did, `${restart} (if it stays down: ${log})`);
  }
  // Started by hand: a second copy would only fail on the lock or the port.
  if (service.adopt && await answers()) return { works: true, note: `running${where}, started outside systemd; left alone` };
  if (!which("systemctl", env)) return { works: false, note: `no systemd: ${service.manual}`, fix: service.manual };
  const failed = prepare?.();
  if (failed) return { works: false, note: failed, fix: "rerun setup" };
  fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.writeFileSync(unit, service.text());
  run("systemctl", ["--user", "daemon-reload"]);
  const r = run("systemctl", ["--user", "enable", "--now", name]);
  if (r.code !== 0) return { works: false, note: `systemctl enable failed: ${r.stderr.trim()}`, fix: `systemctl --user enable --now ${name}` };
  return await waitForAnswer(name, answers, run, timeoutMs) ? { works: true, note: `running${where}` } : silent(`started ${name}`, log);
}

// The environment the runner process really has, drop-ins included; null when the pid and /proc do not say.
function runnerEnvironment({ env, run, which }: ServiceContext): Env | null {
  const pid = runnerPid({ env, run, which });
  if (!pid) return null;
  try {
    return Object.fromEntries(fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean).map((pair) => {
      const at = pair.indexOf("=");
      return [pair.slice(0, at), pair.slice(at + 1)];
    }));
  } catch { return null; }
}

// The runner's pid: systemd's MainPID while the unit runs it; a runner started outside systemd leaves its pid in
// the lock file beside the durable log, which the runner writes while it holds the single-instance lock (runner/main.mjs).
function runnerPid({ env, run, which }: Pick<ServiceContext, "env" | "run" | "which">): string {
  if (which("systemctl", env)) {
    const pid = run("systemctl", ["--user", "show", "-p", "MainPID", "--value", installedServices(env, ["runner"])[0]]).stdout.trim();
    if (/^[1-9]\d*$/.test(pid)) return pid;
  }
  try {
    const lock = path.join(path.dirname(env.TEMMO_RUNNER_DB || path.join(stateDir(env), "runner.db")), "runner.lock");
    const pid = fs.readFileSync(lock, "utf8").trim();
    return /^[1-9]\d*$/.test(pid) ? pid : "";
  } catch { return ""; }
}

/** What a start does while the app offers no sandbox (defaultStartPlace in lib/sessions/launch.ts). */
function noSandbox(env: Env): string {
  if (startPlaceSetting(env) !== "openshell") return "not set up. Your startPlace setting runs sessions on this machine, as you";
  if (hostStartsAllowed(env)) return 'not set up. Sessions you start run on this machine, as you, without asking: "Run without a sandbox" is on';
  return "not set up. Temmo asks before it runs a session you start on this machine, as you";
}

/** Whether a session can run in an OpenShell sandbox: the CLI is installed, its gateway answers, and the runner finds it. */
export function checkSandbox(ctx: ServiceContext, runner: Part): Part {
  const { env, run, which } = ctx;
  const mine = { ...env, PATH: servicePath(env) };
  const theirs = runner.works ? runnerEnvironment(ctx) : null;
  const vm = vmSandboxes(env);
  const installed = which("openshell", mine);
  const bin = vm ? installed && VM_LAUNCHER : theirs?.TEMMO_OPENSHELL_BIN || installed;
  if (!bin) return { works: false, note: `${noSandbox(env)}. OpenShell is not installed`, fix: OPENSHELL_INSTALL };
  const list = run(bin, ["sandbox", "list", "-o", "json"], { env: theirs ?? mine, timeout: OPENSHELL_TIMEOUT_MS });
  let problem = "";
  if (list.code !== 0) problem = (list.stderr || list.stdout).replace(/^\W*(Error:)?\W*/i, "").split("\n")[0].trim() || "no answer";
  else try { parseSandboxList(list.stdout); } catch (error) { problem = (error as Error).message; }
  if (problem) {
    const hasUnit = Boolean(which("systemctl", env)) && run("systemctl", ["--user", "cat", vm ? VM_GATEWAY_UNIT : GATEWAY_UNIT]).code === 0;
    if (vm) {
      const { reason, lead: vmLead, command } = vmGatewayDown(problem, hasUnit);
      return { works: false, note: `not set up. ${reason}: ${problem}`, fix: command, lead: vmLead };
    }
    const { lead, command: fix } = gatewayFix(problem, hasUnit);
    return { works: false, note: `${noSandbox(env)}. OpenShell is installed, but its gateway does not answer: ${problem}`, fix, lead };
  }
  if (!runner.works) return { works: false, note: "not set up. OpenShell answers, but the session runner that uses it is not running", fix: runner.fix };
  if (theirs && !theirs.TEMMO_OPENSHELL_BIN && !which("openshell", theirs)) {
    return { works: false, note: `not set up. The runner does not find ${bin}: its PATH lacks ${path.dirname(bin)}`, fix: `systemctl --user edit --full ${installedServices(env, ["runner"])[0]} (add ${path.dirname(bin)} to its PATH), then restart it` };
  }
  return { works: true, note: startPlaceSetting(env) === "openshell" ? "ready. Sessions you start in a git repo run in it" : "ready. Your startPlace setting puts sessions outside it unless you pick OpenShell" };
}

/** What runs unprotected without OpenShell. */
export const WITHOUT_SANDBOX = `  Without it, builders and agents started by agents do not run, and a session you start runs as you, with your full access.
  Agents you start in a terminal run as you either way.`;

/** What setup prints about the sandbox: one line when it is ready, the fix when it is not, and how to install it when it is missing. */
export function sandboxReport({ note, fix, lead }: Part): string {
  if (fix !== OPENSHELL_INSTALL) return `sandbox: ${note}${lead ? `\n  ${lead}: ${fix}` : ""}`;
  return `
Sandbox (recommended): not installed yet
  Install OpenShell, so sessions you start from the phone can run in a sandbox:
    ${OPENSHELL_INSTALL}
  ${OPENSHELL_NEEDS} Then run setup again to finish.
${WITHOUT_SANDBOX}`;
}

/** The one-line note for user services that stop at logout; "" when lingering is already on or systemd is absent. */
export function lingerNote({ env, run, which }: ServiceContext): string {
  if (!which("systemctl", env)) return "";
  if (which("loginctl", env)) {
    const user = env.USER || os.userInfo().username;
    const r = run("loginctl", ["show-user", user, "--property=Linger"]);
    if (r.code === 0 && /Linger=yes/.test(r.stdout)) return "";
  }
  // Only printed, never run: enabling lingering is the user's choice and may need admin rights.
  return "note: user services stop when you log out unless lingering is on. Keep them running with: loginctl enable-linger";
}

/** The closing summary: what works, what does not, and the one next step. */
export function summary(parts: [string, Part][], done: string): string {
  const missing = parts.filter(([, part]) => !part.works);
  const names = (list: [string, Part][]) => list.map(([label]) => label).join(", ") || "nothing yet";
  const fix = missing.find(([, part]) => part.fix)?.[1].fix;
  return ["", "Summary", `  works now: ${names(parts.filter(([, part]) => part.works))}`,
    ...missing.map(([label, part]) => `  not working: ${label}: ${part.note}`),
    `  next step: ${fix ? `${fix}${fix === "rerun setup" ? "" : "\n             then rerun setup to check"}` : done}`].join("\n");
}
