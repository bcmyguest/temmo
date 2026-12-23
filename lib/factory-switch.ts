// A project's factory state. Two markers hold it, so older versions still read them: "factory" (on, off or scheduled;
// absent follows defaults.json) and the new-work pause (lib/project-pause.ts), which over a factory whose tick works is Draining.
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

/** Why Draining is refused: a pause may never start the merge sweep of a factory that was off. */
export const NOTHING_TO_DRAIN = "The factory is not running, so nothing drains. Hold new sessions instead.";

/** The factory's state now. A pause marker over a tick that is off (Off, or outside the window) sets held and starts nothing. */
export function factoryState(cfg: FactoryConfig, env: NodeJS.ProcessEnv = process.env, now = Date.now()): FactoryState {
  const own = switchOf(cfg, env);
  const held = isProjectPaused(cfg);
  if (own === "off") return { state: "off", ticks: false, starts: false, held };
  const working = { state: held ? "draining" : own === "on" ? "running" : "scheduled", ticks: true, starts: !held, held } as const;
  if (own === "on") return working;
  try {
    const plan = readFactoryPlan(cfg);
    if (!plan?.window) return { state: "scheduled", ticks: false, starts: false, held, problem: "no window is set" };
    const { open, until } = windowAt(plan.window, plan.timeZone, now);
    return open ? working : { state: "scheduled", ticks: false, starts: false, held, opensAt: until };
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
export function setFactoryState(cfg: FactoryConfig, state: FactoryStateName, env: NodeJS.ProcessEnv = process.env): void {
  if (state === "scheduled" && !readFactoryPlan(cfg)?.window) throw new Error("Set a window before scheduling the factory");
  if (state === "draining") {
    if (!factoryState(cfg, env).ticks) throw new Error(NOTHING_TO_DRAIN);
    setProjectPaused(cfg, true);
    return;
  }
  writeSwitch(cfg, state === "running" ? "on" : state);
  setProjectPaused(cfg, false);
}
