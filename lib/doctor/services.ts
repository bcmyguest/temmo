/** The service checks: bus, runner and UI answer; each has a systemd user unit; OpenShell is ready. */
import { existsSync } from "node:fs";
import path from "node:path";
import { installedServices, unitsDir, type ServiceRole } from "../names.ts";
import { checkSandbox, POSTGRES_UP, type Part, type ServiceContext } from "../setup-services.ts";
import { DOCKER_ACCESS, dockerRefused } from "../setup-prereqs.ts";
import type { DoctorCheck } from "./types.ts";

const hasUnit = (env: NodeJS.ProcessEnv, name: string) => existsSync(path.join(unitsDir(env), `${name}.service`));

// Restarts the unit under its installed name; without one, setup installs it.
function startFix(env: NodeJS.ProcessEnv, role: ServiceRole): string {
  const name = installedServices(env, [role])[0];
  return hasUnit(env, name) ? `systemctl --user restart ${name}` : "temmo setup";
}

/** Postgres accepts a connection; the bus and the runner exit without it. */
export const checkPostgres: DoctorCheck = async ({ env, run, which, probes }) => {
  if (await probes.postgres()) return { part: "postgres", status: "ok", found: "accepts connections" };
  const refused = Boolean(which("docker", env)) && dockerRefused(run("docker", ["compose", "ls"]).stderr);
  return { part: "postgres", status: "fail", found: `does not accept connections; the bus and the runner need it${refused ? "; Docker refuses your user" : ""}`, fix: refused ? DOCKER_ACCESS : POSTGRES_UP };
};

/** One part's health probe: the bus with the token from defaults.json, the runner on its socket, the UI at its URL. */
export function answerCheck(role: ServiceRole): DoctorCheck {
  return async ({ env, probes }) => (await probes[role]()
    ? { part: role, status: "ok", found: "answers" }
    : { part: role, status: "fail", found: "does not answer", fix: startFix(env, role) });
}

/** One service unit: active under systemd, answering without it (started by hand), or down. */
export function unitCheck(role: ServiceRole): DoctorCheck {
  return async ({ env, run, probes }) => {
    const name = installedServices(env, [role])[0];
    const state = run("systemctl", ["--user", "is-active", name]).stdout.trim();
    if (state === "active") return { part: name, status: "ok", found: "unit is active" };
    const up = await probes[role]();
    if (!hasUnit(env, name)) {
      return up
        ? { part: name, status: "ok", found: "started by hand, no unit" }
        : { part: name, status: "warn", found: "no unit installed", fix: "temmo setup" };
    }
    // Restarting the unit beside a hand-started process would fail on the taken port.
    if (up) return { part: name, status: "warn", found: `started by hand; its unit is ${state || "not running"}`, fix: `stop the one started by hand, then ${startFix(env, role)}` };
    return { part: name, status: "fail", found: `unit is ${state || "not running"}`, fix: startFix(env, role) };
  };
}

/** OpenShell, through the same check setup runs; a missing sandbox warns, it does not fail. */
export const checkSandboxPart: DoctorCheck = async ({ env, root, run, which, probes }) => {
  const runner: Part = { works: await probes.runner(), note: "", fix: startFix(env, "runner") };
  const ctx: ServiceContext = { env, root, run, which, pgUp: false, upgrade: null };
  const part = checkSandbox(ctx, runner);
  return { part: "sandbox", status: part.works ? "ok" : "warn", found: part.note, fix: part.works ? undefined : part.fix };
};
