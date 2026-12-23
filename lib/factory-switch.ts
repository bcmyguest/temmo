// A project's factory state. Two markers hold it, so older versions still read them: "factory" (on, off or scheduled;
// absent follows defaults.json) and the new-work pause (lib/project-pause.ts), which over a factory that runs is Draining.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { autoDefaults } from "./config.ts";
import { readFactoryPlan, windowAt } from "./factory-plan.ts";
import { isProjectPaused, setProjectPaused } from "./project-pause.ts";

export const FACTORY_STATES = ["off", "draining", "running", "scheduled"] as const;
export type FactoryStateName = (typeof FACTORY_STATES)[number];
export type FactoryConfig = { stateDir: string; project: string };
export type FactoryState = {
  state: FactoryStateName;
  /** The tick works: merge sweep, reconcile, stall checks. */
  ticks: boolean;
  /** The factory may start runs. */
  starts: boolean;
  /** New sessions and threads are blocked by the pause marker, whatever the factory does. */
  held: boolean;
  /** Why a scheduled factory cannot read its window. */
  problem?: string;
  /** Scheduled outside its window: when it next opens, null when never. */
  opensAt?: number | null;
};

type Switch = "on" | "off" | "scheduled";

const marker = (cfg: FactoryConfig) => join(cfg.stateDir, cfg.project, "factory");

/** The project's own factory switch, or undefined when it follows defaults.json "factory". */
export function factorySwitch(cfg: FactoryConfig): Switch | undefined {
  let value: string;
  try {
    value = readFileSync(marker(cfg), "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return value === "on" || value === "off" || value === "scheduled" ? value : undefined;
}

function writeSwitch(cfg: FactoryConfig, value: Switch): void {
  const file = marker(cfg);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${value}\n`, { mode: 0o600 });
}

const switchOf = (cfg: FactoryConfig, env: NodeJS.ProcessEnv): Switch => factorySwitch(cfg) ?? (autoDefaults(env)?.factory === true ? "on" : "off");

/** The factory's state now. Off with a pause marker stays Off, with held set: the tick was off and stays off. */
export function factoryState(cfg: FactoryConfig, env: NodeJS.ProcessEnv = process.env, now = Date.now()): FactoryState {
  const own = switchOf(cfg, env);
  const held = isProjectPaused(cfg);
  if (own === "off") return { state: "off", ticks: false, starts: false, held };
  if (held) return { state: "draining", ticks: true, starts: false, held };
  if (own === "on") return { state: "running", ticks: true, starts: true, held };
  try {
    const plan = readFactoryPlan(cfg);
    if (!plan?.window) return { state: "scheduled", ticks: false, starts: false, held, problem: "no window is set" };
    const { open, until } = windowAt(plan.window, plan.timeZone, now);
    return { state: "scheduled", ticks: open, starts: open, held, ...(open ? {} : { opensAt: until }) };
  } catch (error) {
    return { state: "scheduled", ticks: false, starts: false, held, problem: (error as Error).message };
  }
}

/** Whether the factory tick works now: Running, Draining, or Scheduled inside its window. */
export function factoryOn(cfg: FactoryConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  return factoryState(cfg, env).ticks;
}

export function setFactoryOn(cfg: FactoryConfig, on: boolean): void {
  writeSwitch(cfg, on ? "on" : "off");
}

/** Sets the state. The order of the two writes never passes through a state that starts more than either end does. */
export function setFactoryState(cfg: FactoryConfig, state: FactoryStateName): void {
  if (state === "scheduled" && !readFactoryPlan(cfg)?.window) throw new Error("Set a window before scheduling the factory");
  if (state === "draining") {
    setProjectPaused(cfg, true);
    // A project that only follows defaults.json gets its own switch, so the built-in schedule ticks it (factory-ticks.ts).
    if (!["on", "scheduled"].includes(factorySwitch(cfg) ?? "")) writeSwitch(cfg, "on");
    return;
  }
  writeSwitch(cfg, state === "running" ? "on" : state);
  setProjectPaused(cfg, false);
}
