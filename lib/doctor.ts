/**
 * `temmo doctor`: a read-only health check of one Temmo install, one line per part (ok, warn or fail), the finding,
 * and the command that fixes it. Every check runs beside the others under a time limit; a check that throws or hangs
 * becomes a fail line, never a crash. Changes and starts nothing.
 */
import os from "node:os";
import path from "node:path";
import { DEFAULT_URL, autoDefaults, configDir } from "./config.ts";
import { pgReachable } from "./postgres.ts";
import { packageRoot } from "./install-cursor.ts";
import { defaultRun, defaultWhich, UI_URL } from "./setup.ts";
import { busAnswers, runnerAnswers, uiAnswers } from "./setup-services.ts";
import { answerCheck, checkPostgres, checkSandboxPart, unitCheck } from "./doctor/services.ts";
import { checkConfig, checkNode, checkProjects, checkVersion } from "./doctor/basic.ts";
import { checkGit, checkGh, checkHarnesses } from "./doctor/tools.ts";
import { temmoWord } from "./temmo-command.ts";
import { CHECK_TIMEOUT_MS, COMMAND_TIMEOUT_MS, type DoctorCheck, type DoctorDeps, type DoctorLine } from "./doctor/types.ts";

/** The parts doctor checks, in report order; the label names the line when the check itself cannot. */
const CHECKS: [string, DoctorCheck][] = [
  ["node", checkNode],
  ["config", checkConfig],
  ["projects", checkProjects],
  ["postgres", checkPostgres],
  ["bus", answerCheck("bus")],
  ["runner", answerCheck("runner")],
  ["ui", answerCheck("ui")],
  ["temmo-bus", unitCheck("bus")],
  ["temmo-ui", unitCheck("ui")],
  ["temmo-runner", unitCheck("runner")],
  ["sandbox", checkSandboxPart],
  ["git", checkGit],
  ["gh", checkGh],
  ["agents", checkHarnesses],
  ["version", checkVersion],
];

/** Resolves or rejects at the deadline, so a hung probe still yields a fail line. */
function withTimeout<T>(line: Promise<T>, label: string, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} did not answer within ${timeoutMs / 1000}s`)), timeoutMs);
    line.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** One check as one line: its own result, or a fail naming what went wrong. */
async function runCheck([label, check]: [string, DoctorCheck], deps: DoctorDeps, timeoutMs: number): Promise<DoctorLine> {
  try {
    const line = await withTimeout(Promise.resolve().then(() => check(deps)), label, timeoutMs);
    return { ...line, part: line.part || label };
  } catch (error) {
    return { part: label, status: "fail", found: (error as Error).message || String(error) };
  }
}

/** The report: one line per part, or JSON; fail lines carry the fix command. */
export function formatDoctor(lines: DoctorLine[], json: boolean): string {
  if (json) return JSON.stringify(lines, null, 2);
  const width = Math.max(4, ...lines.map((line) => line.part.length));
  return lines.map((line) => `${line.part.padEnd(width)}  ${line.status.padEnd(4)}  ${line.found}${line.fix ? `  [fix: ${line.fix}]` : ""}`).join("\n");
}

type Probes = DoctorDeps["probes"];

/** Asks each service once, before any check runs a command: a command blocks the process and would time a probe out. */
async function askOnce(probes: Probes, timeoutMs: number): Promise<Probes> {
  const ask = (role: keyof Probes) => {
    const answer = withTimeout(Promise.resolve().then(() => probes[role]()), role, timeoutMs);
    return () => answer;
  };
  const asked = { postgres: ask("postgres"), bus: ask("bus"), runner: ask("runner"), ui: ask("ui") };
  await Promise.allSettled([asked.postgres(), asked.bus(), asked.runner(), asked.ui()]);
  return asked;
}

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv; home?: string; root?: string; run?: typeof defaultRun; which?: typeof defaultWhich;
  probes?: Probes; out?: NodeJS.WritableStream; timeoutMs?: number;
}

/** Runs every check beside the others and prints the report; exit 1 when any part fails. Read-only. */
export async function doctor(argv: string[] = [], {
  env = process.env, home = env.HOME || os.homedir(), root = packageRoot(import.meta.url) || env.HOME || process.cwd(),
  run = defaultRun, which = defaultWhich, probes, out = process.stdout, timeoutMs = CHECK_TIMEOUT_MS,
}: DoctorOptions = {}): Promise<number> {
  const unknown = argv.filter((arg) => arg !== "--json");
  if (unknown.length) {
    out.write(`temmo: doctor: unknown argument ${unknown.join(" ")}; usage: temmo doctor [--json]\n`);
    return 1;
  }
  const defaults = autoDefaults(env) || {};
  const deps: DoctorDeps = {
    env, home, root, which,
    run: (cmd, args, opts) => run(cmd, args, { timeout: COMMAND_TIMEOUT_MS, ...opts }),
    probes: await askOnce(probes || {
      postgres: () => pgReachable(env),
      bus: () => busAnswers(String(defaults.url || DEFAULT_URL), String(defaults.tokenFile || path.join(configDir(env), "bus-token"))),
      runner: () => runnerAnswers(env),
      ui: () => uiAnswers(UI_URL),
    }, timeoutMs),
  };
  const lines = await Promise.all(CHECKS.map(([label, check]) => runCheck([label, check], deps, timeoutMs)));
  const json = argv.includes("--json");
  // A shell without the command gets the form it can run; --json keeps the short one.
  const shown = json ? lines : lines.map((line) => ({ ...line, fix: line.fix?.replace(/\btemmo setup\b/, `${temmoWord(env)} setup`) }));
  out.write(`${formatDoctor(shown, json)}\n`);
  return lines.some((line) => line.status === "fail") ? 1 : 0;
}
