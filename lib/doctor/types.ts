/** One line per doctor check, plus the injected deps so tests drive each check on its own. */
import type { Run, Which } from "../setup-services.ts";

export type DoctorStatus = "ok" | "warn" | "fail";
export interface DoctorLine { part: string; status: DoctorStatus; found: string; fix?: string }
export type DoctorCheck = (deps: DoctorDeps) => DoctorLine | Promise<DoctorLine>;

export interface DoctorDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  root: string;
  run: Run;
  which: Which;
  probes: { postgres: () => Promise<boolean>; bus: () => Promise<boolean>; runner: () => Promise<boolean>; ui: () => Promise<boolean> };
}

/** Time budget for one command a check runs; it blocks the others meanwhile, so it is short. */
export const COMMAND_TIMEOUT_MS = 8000;
/** Time budget for one check; a check past it becomes a fail line and never hangs the report. */
export const CHECK_TIMEOUT_MS = 20_000;
