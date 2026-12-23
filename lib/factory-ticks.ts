// The built-in "factories" schedule: one factory tick per project whose factory switch is on or scheduled, so a repo opened from
// the UI needs no hand-written schedules.json entry. A project a schedules.json entry already ticks is left to it.
import path from "node:path";
import { factorySwitch } from "./factory-switch.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- project configs and schedule entries are user JSON
type Json = any;

export const FACTORIES_SCHEDULE = "factories";
export const FACTORIES_EVERY_MS = 10 * 60_000;
export const FACTORY_TICK_TIMEOUT_MS = 9 * 60_000;
const TICK_SCRIPT = "factory-tick.mjs";

/** Roots a schedules.json entry already runs factory-tick.mjs in. */
export function scheduledFactoryRoots(entries: Json[]): Set<string> {
  return new Set(entries.filter((entry) => entry?.name !== FACTORIES_SCHEDULE && (entry?.command ?? []).some((arg: unknown) => path.basename(String(arg)) === TICK_SCRIPT))
    .map((entry) => path.resolve(String(entry.cwd))));
}

/** The projects the built-in schedule ticks: switch explicitly on or scheduled, an absolute root, not ticked by a schedules.json entry. */
export function factoryProjects(projects: Json[], entries: Json[], switchOf: (cfg: Json) => string | undefined = (cfg) => factorySwitch(cfg)): Json[] {
  const scheduled = scheduledFactoryRoots(entries);
  return projects.filter((cfg) => typeof cfg?.root === "string" && path.isAbsolute(cfg.root) && !scheduled.has(path.resolve(cfg.root)) && ["on", "scheduled"].includes(switchOf(cfg) ?? ""));
}

/** The schedule entry: runs runner/factory-ticks.mjs from the checkout this runner runs. */
export function factoriesEntry({ nodePath = process.execPath, checkout }: { nodePath?: string; checkout: string }) {
  return {
    name: FACTORIES_SCHEDULE, everyMs: FACTORIES_EVERY_MS, cwd: checkout, timeoutMs: 3 * FACTORY_TICK_TIMEOUT_MS, reportsOutcome: true as const,
    command: [nodePath, path.join(checkout, "runner", "factory-ticks.mjs")],
  };
}
