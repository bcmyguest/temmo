import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { autoDefaults } from "./config.ts";

export type FactoryConfig = { stateDir: string; project: string };

const marker = (cfg: FactoryConfig) => join(cfg.stateDir, cfg.project, "factory");

/** The project's own factory switch, "on" or "off", or undefined when it follows defaults.json "factory". */
export function factorySwitch(cfg: FactoryConfig): "on" | "off" | undefined {
  let value: string;
  try {
    value = readFileSync(marker(cfg), "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return value === "on" || value === "off" ? value : undefined;
}

/** Whether the project's factory runs: its own switch, else defaults.json "factory". */
export function factoryOn(cfg: FactoryConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const own = factorySwitch(cfg);
  return own ? own === "on" : autoDefaults(env)?.factory === true;
}

export function setFactoryOn(cfg: FactoryConfig, on: boolean): void {
  const file = marker(cfg);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, on ? "on\n" : "off\n", { mode: 0o600 });
}
