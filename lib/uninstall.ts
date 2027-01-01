/**
 * `temmo uninstall`: lists what `temmo setup` installed, and removes it after a yes. Your data stays: it is listed with
 * the command that removes it (lib/uninstall-kept.ts). Refuses a live git checkout and a running turn without a flag.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import type { KeyInput } from "./afk-cli.ts";
import { UNIT_PREFIX } from "./builder/state.ts";
import { holdTurns, inFlight, parseService, releaseTurns } from "./deploy-tree.ts";
import { packageRoot } from "./install-cursor.ts";
import { installedServices, unitsDir } from "./names.ts";
import { appDir } from "./npm-app.ts";
import { askYesNo, phone, phoneRecord } from "./phone.ts";
import { pgDataDir } from "./postgres.ts";
import { defaultRun, defaultWhich } from "./setup-prereqs.ts";
import { type Run, type Which, runnerAnswers } from "./setup-services.ts";
import { isTerminal } from "./setup-steps.ts";
import { NPX, commandFile, isOurCommand, temmoWord } from "./temmo-command.ts";
import { type Step, pluginSteps } from "./uninstall-plugins.ts";
import { keptReport } from "./uninstall-kept.ts";

type Env = NodeJS.ProcessEnv;
interface Options {
  env?: Env; home?: string; root?: string; out?: NodeJS.WritableStream; stdin?: KeyInput; run?: Run; which?: Which;
  turns?: (env: Env) => Promise<string[]>; hold?: (env: Env, ttlMs: number) => Promise<boolean>; release?: (env: Env) => Promise<void>; runnerUp?: (env: Env) => Promise<boolean>;
}
interface Machine { env: Env; home: string; root: string; share: string; run: Run; which: Which }

const FLAGS = { yes: { type: "boolean" }, force: { type: "boolean" }, checkout: { type: "boolean" } } as const;
const USAGE = "usage: temmo uninstall [--yes] [--force] [--checkout]";
const HOLD_MS = 120_000;
const DOCKER_TIMEOUT_MS = 60_000;
// The compose project in deploy/postgres/compose.yaml.
const COMPOSE_LABEL = "label=com.docker.compose.project=ai-collab-postgres";
// What setup keeps in ~/.local/share/temmo; task lists live there too and stay.
const SHARE_PARTS = ["claude-plugin", "codex-plugin", "app", "app.new", "app.old"];

const unitFile = (env: Env, name: string) => path.join(unitsDir(env), `${name}.service`);
const services = (env: Env): string[] => installedServices(env).filter((name) => fs.existsSync(unitFile(env, name)));

/** The command a service really runs, drop-ins included, with systemd's escapes undone. */
function serviceCommand(env: Env, home: string, name: string): string {
  const dir = `${unitFile(env, name)}.d`;
  const dropIns = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith(".conf")).sort().map((file) => fs.readFileSync(path.join(dir, file), "utf8")) : [];
  return parseService(fs.readFileSync(unitFile(env, name), "utf8"), dropIns).execStart.join(" ").replace(/%h/g, home).replace(/%%/g, "%").replace(/\$\$/g, "$");
}

/** Why this looks like a live git checkout and not an app setup copied; "" when it does not. */
function checkoutInUse({ env, home, root }: Machine): string {
  for (const name of services(env)) {
    const command = serviceCommand(env, home, name);
    if (!command.includes(`${appDir(home)}${path.sep}`)) return `${name} does not run the installed app but: ${command}`;
  }
  return fs.existsSync(path.join(root, ".git")) ? `this temmo runs from the git checkout ${root}` : "";
}

/** Work a stopped runner would cut: its turns, and builders, which run as units of their own. */
async function runningWork({ env, run, which }: Machine, turns: (env: Env) => Promise<string[]>): Promise<string[]> {
  const units = which("systemctl", env) ? run("systemctl", ["--user", "list-units", "--plain", "--no-legend", "--state=active,activating", `${UNIT_PREFIX}*.service`]).stdout : "";
  return [...await turns(env), ...units.split("\n").map((line) => line.trim().split(/\s+/)[0]).filter(Boolean)];
}

function removeServices({ env, run, which }: Machine, names: string[]): string {
  if (which("systemctl", env)) {
    const r = run("systemctl", ["--user", "disable", "--now", ...names]);
    if (r.code !== 0) return `systemctl --user disable --now ${names.join(" ")}: ${r.stderr.trim() || `exit ${r.code}`}`;
  }
  for (const name of names) for (const file of [unitFile(env, name), `${unitFile(env, name)}.d`]) fs.rmSync(file, { recursive: true, force: true });
  if (which("systemctl", env)) run("systemctl", ["--user", "daemon-reload"]);
  return "";
}

// Another install on this machine uses the same compose project, so only a container on this home's data folder is ours.
function postgresSteps({ env, root, run, which }: Machine): Step[] {
  if (env.TEMMO_PG_HOST || env.TEMMO_PG_PORT || !which("docker", env)) return [];
  const data = pgDataDir(env);
  const ids = run("docker", ["ps", "-aq", "--filter", COMPOSE_LABEL], { env, timeout: DOCKER_TIMEOUT_MS }).stdout.split("\n").filter(Boolean);
  const ours = ids.some((id) => run("docker", ["inspect", "-f", "{{range .Mounts}}{{println .Source}}{{end}}", id], { env, timeout: DOCKER_TIMEOUT_MS }).stdout.split("\n").includes(data));
  if (!ours) return [];
  return [{ what: "Docker: the Postgres container and its network; the data stays", remove: () => {
    const r = run("docker", ["compose", "-f", path.join(root, "deploy", "postgres", "compose.yaml"), "down"], { env, timeout: DOCKER_TIMEOUT_MS });
    return r.code === 0 ? "" : `docker compose down: ${r.stderr.trim() || `exit ${r.code}`}`;
  } }];
}

function phoneSteps({ env, run, which }: Machine): Step[] {
  if (!phoneRecord(env)?.serveAdded) return [];
  return [{ what: "Tailscale: the address that serves the app to your tailnet", remove: async () => {
    let text = "";
    const quiet = new Writable({ write(chunk, _encoding, done) { text += chunk; done(); } });
    return await phone(["--off"], { env, out: quiet, err: quiet, run, which }) === 0 ? "" : text.trim();
  } }];
}

const removePath = (file: string) => () => { try { fs.rmSync(file, { recursive: true, force: true }); return ""; } catch (error) { return (error as Error).message; } };

function fileSteps({ home, share }: Machine): Step[] {
  const command = commandFile(home);
  const parts = SHARE_PARTS.map((name) => path.join(share, name)).filter((file) => fs.existsSync(file));
  return [
    ...(isOurCommand(command) ? [{ what: `the command ${command}`, remove: removePath(command) }] : []),
    ...parts.map((file) => ({ what: `the folder ${file}`, remove: removePath(file) })),
  ];
}

/** Runs uninstall and returns an exit code; the machine's commands and checks are injectable for tests. */
export async function uninstall(argv: string[] = [], { env: base = process.env, home = base.HOME || os.homedir(), root = packageRoot(import.meta.url) as string, out = process.stdout, stdin, run = defaultRun, which = defaultWhich, turns = inFlight, hold = holdTurns, release = releaseTurns, runnerUp = runnerAnswers }: Options = {}): Promise<number> {
  const say = (line: string) => out.write(`${line}\n`);
  let flags: { yes?: boolean; force?: boolean; checkout?: boolean };
  try { flags = parseArgs({ args: argv, options: FLAGS, strict: true }).values; } catch (error) { say(`uninstall: ${(error as Error).message}\n${USAGE}`); return 2; }
  const env = { ...base, HOME: home };
  const machine: Machine = { env, home, root, share: path.dirname(appDir(home)), run, which };
  const names = services(env);
  const steps = [...phoneSteps(machine), ...pluginSteps(machine), ...postgresSteps(machine), ...fileSteps(machine)];
  const units = names.flatMap((name) => [unitFile(env, name), `${unitFile(env, name)}.d`].filter((file) => fs.existsSync(file))
    .map((file) => file.endsWith(".d") ? `  - the folder ${file}, with any drop-in you wrote: ${fs.readdirSync(file).join(", ") || "empty"}` : `  - the user service ${name}: ${file}`));
  const nothing = !names.length && !steps.length;
  say(nothing ? "Nothing that setup installed is here." : ["temmo uninstall removes:", ...units, ...steps.map((step) => `  - ${step.what}`)].join("\n"));
  const kept = keptReport(machine);
  if (kept) say(`\n${kept}`);
  if (nothing) return 0;
  say("");

  const checkout = flags.checkout ? "" : checkoutInUse(machine);
  if (checkout) { say(`Refused: ${checkout}. To remove the install anyway, and leave the checkout, add --checkout.`); return 1; }
  const refuseBusy = (busy: string[]) => { say(`Refused: work is running and would be cut: ${busy.join(", ")}. Wait for it, or add --force.`); return 1; };
  const busy = flags.force ? [] : await runningWork(machine, turns);
  if (busy.length) return refuseBusy(busy);
  if (!flags.yes) {
    if (!stdin || !isTerminal(stdin, out)) { say(`Nothing was removed. To remove it, run: ${[temmoWord(env), "uninstall", ...argv, "--yes"].join(" ")}`); return 0; }
    if (!await askYesNo("Remove what is listed at the top?", out, stdin)) { say("Nothing was removed."); return 0; }
  }

  if (!flags.force) {
    // A turn may have started while the question was open.
    await hold(env, HOLD_MS);
    const late = await runningWork(machine, turns);
    if (late.length) { await release(env); return refuseBusy(late); }
  }
  if (names.length) {
    const failed = removeServices(machine, names);
    // The services still run the app, so nothing else goes.
    if (failed) { await release(env); say(`failed: ${failed}\nNothing was removed.`); return 1; }
    say(`removed: the user service(s) ${names.join(", ")}`);
  }
  if (await runnerUp(env)) say("note: a session runner started by hand still runs; stop it yourself");
  let failures = 0;
  for (const step of steps) {
    const failed = await step.remove();
    if (failed) failures++;
    say(failed ? `failed: ${step.what}: ${failed}` : `removed: ${step.what}`);
  }
  try { fs.rmdirSync(machine.share); } catch { /* task lists, or a folder that failed above */ }
  say(failures ? `\n${failures} item(s) are left. Fix what failed, then run: ${NPX} uninstall` : `\nTemmo is removed${kept ? "; what it kept is listed above" : ""}. To install it again: ${NPX} setup`);
  return failures ? 1 : 0;
}
