/**
 * What `temmo setup` needs on the machine before it can do anything: Node, Docker and an agent CLI, reported together.
 * Imports only Node built-ins that old versions have: scripts/temmo.mjs runs it where the rest of the CLI does not load.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Run, RunOptions, RunResult, Which } from "./setup-services.ts";

export interface Harness { peer: string; bin: string; fallback?: string }

const DOCKER_TIMEOUT_MS = 15_000;
export const DOCKER_INSTALL = "install Docker: https://docs.docker.com/engine/install/";
// From Docker's own page; the group is as powerful as root there, so this is said and never run.
export const DOCKER_ACCESS = "let your user reach Docker: sudo usermod -aG docker $USER, then log out and back in (members of that group can act as root: https://docs.docker.com/engine/install/linux-postinstall/)";
export const HARNESSES: Harness[] = [
  { peer: "claude", bin: "claude" },
  { peer: "codex", bin: "codex" },
  // Cursor renamed its CLI to `agent`; the older `cursor-agent` still counts as installed.
  { peer: "cursor", bin: "agent", fallback: "cursor-agent" },
  { peer: "opencode", bin: "opencode" },
  { peer: "pi", bin: "pi" },
];

export function defaultRun(cmd: string, args: string[], opts: RunOptions = {}): RunResult {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts, env: { ...process.env, ...opts.env } });
  return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || String(r.error?.message || "") };
}

export function defaultWhich(bin: string, env: NodeJS.ProcessEnv): string {
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, bin))) return path.join(dir, bin);
  }
  return "";
}

// The major version package.json asks for.
function wantedNode(): number {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { engines: { node: string } };
  return Number(/\d+/.exec(pkg.engines.node)?.[0]);
}

/** Whether this Node is older than package.json allows. */
export function nodeTooOld(version: string = process.versions.node): boolean {
  return Number.parseInt(version, 10) < wantedNode();
}

/** Whether Docker runs but refuses this user its socket. */
export const dockerRefused = (stderr: string): boolean => /permission denied/i.test(stderr) && /docker/i.test(stderr);

// Asks the daemon through compose, so one call finds a missing plugin, a stopped daemon and a user without access.
function dockerProblem(env: NodeJS.ProcessEnv, run: Run, which: Which): string {
  if (!which("docker", env)) return `Docker, for Temmo's Postgres: ${DOCKER_INSTALL}`;
  const r = run("docker", ["compose", "ls"], { env, timeout: DOCKER_TIMEOUT_MS });
  if (r.code !== 0 && dockerRefused(r.stderr)) return `Docker is installed, but refuses your user: ${DOCKER_ACCESS}`;
  return r.code === 0 ? "" : `Docker is installed, but does not work for you: ${r.stderr.trim().split("\n")[0] || `exit ${r.code}`}`;
}

/** One line per missing prerequisite; [] when nothing is missing. */
export function missingPrerequisites({ env = process.env, run = defaultRun, which = defaultWhich, node = process.versions.node, needsDocker = true }: { env?: NodeJS.ProcessEnv; run?: Run; which?: Which; node?: string; needsDocker?: boolean }): string[] {
  const agent = HARNESSES.some((h) => which(h.bin, env) || (h.fallback && which(h.fallback, env)));
  return [
    nodeTooOld(node) ? `Node ${wantedNode()} or newer (this is ${node}): https://nodejs.org/en/download` : "",
    needsDocker ? dockerProblem(env, run, which) : "",
    agent ? "" : "an agent CLI: install one of claude (Claude Code), codex, agent (Cursor), opencode or pi, and sign in to it",
  ].filter(Boolean);
}
