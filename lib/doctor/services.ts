/** The service checks: bus, runner and UI answer; each has a systemd user unit; OpenShell is ready. */
import { existsSync } from "node:fs";
import path from "node:path";
import { serviceName, installedServices, unitsDir, type ServiceRole } from "../names.ts";
import { busAnswers, checkSandbox, runnerAnswers, type Part, type ServiceContext } from "../setup-services.ts";
import type { DoctorCheck, DoctorDeps } from "./types.ts";

/** The message bus answers a read with the token from defaults.json. */
export const checkBus: DoctorCheck = async ({ env, probes }) => {
  const up = await probes.bus();
  return up
    ? { part: "bus", status: "ok", found: "answers" }
    : { part: "bus", status: "fail", found: "does not answer", fix: "systemctl --user restart temmo-bus (or: temmo setup)" };
};

/** The session runner answers its health check on the control socket. */
export const checkRunner: DoctorCheck = async ({ probes }) => {
  const up = await probes.runner();
  return up
    ? { part: "runner", status: "ok", found: "answers" }
    : { part: "runner", status: "fail", found: "does not answer", fix: "systemctl --user restart temmo-runner (or: temmo setup)" };
};

/** A Temmo UI answers at its URL. */
export const checkUi: DoctorCheck = async ({ probes }) => {
  const up = await probes.ui();
  return up
    ? { part: "ui", status: "ok", found: "answers" }
    : { part: "ui", status: "fail", found: "does not answer", fix: "systemctl --user restart temmo-ui (or: temmo setup)" };
};
/** One service unit: active under systemd, or answering with no unit (started by hand), or down. */
export function unitCheck(role: ServiceRole): DoctorCheck {
  return async ({ env, run, probes }) => {
    const name = installedServices(env, [role])[0] || serviceName(role);
    const unit = path.join(unitsDir(env), `${name}.service`);
    const state = run("systemctl", ["--user", "is-active", name]).stdout.trim();
    if (state === "active") return { part: name, status: "ok", found: `unit ${unit} is active` };
    if (!existsSync(unit)) {
      const up = await probes[role]();
      return up
        ? { part: name, status: "ok", found: "answering, started by hand" }
        : { part: name, status: "warn", found: `no unit at ${unit}`, fix: "temmo setup" };
    }
    return { part: name, status: "fail", found: `unit ${name} is ${state || "not running"}`,
      fix: `systemctl --user restart ${name}` };
  };
}

/** OpenShell, through the same check setup runs; a missing sandbox warns, it does not fail. */
export const checkSandboxPart: DoctorCheck = async ({ env, root, run, which, probes }) => {
  const runner: Part = { works: await probes.runner(), note: "", fix: "systemctl --user restart temmo-runner" };
  const ctx: ServiceContext = { env, root, run, which, pgUp: false, upgrade: null };
  const part = checkSandbox(ctx, runner);
  return { part: "sandbox", status: part.works ? "ok" : "warn", found: part.note, fix: part.works ? undefined : part.fix };
};
