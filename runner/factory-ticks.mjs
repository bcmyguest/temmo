#!/usr/bin/env node
// Built-in schedule "factories": runs factory-tick.mjs in each project whose factory switch is on (lib/factory-ticks.ts).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProjects } from "../lib/config.ts";
import { factoryProjects, FACTORY_TICK_TIMEOUT_MS } from "../lib/factory-ticks.ts";
import { loadSchedules } from "./schedules.ts";

const tick = join(dirname(fileURLToPath(import.meta.url)), "factory-tick.mjs");
const projects = factoryProjects(loadProjects(process.env, { host: "operator" }), loadSchedules(process.env).entries);
const outcomes = [];
for (const cfg of projects) {
  const result = spawnSync(process.execPath, [tick], { cwd: cfg.root, encoding: "utf8", timeout: FACTORY_TICK_TIMEOUT_MS });
  for (const line of `${result.stdout ?? ""}${result.stderr ?? ""}`.split("\n").filter(Boolean)) console.log(`${cfg.project}: ${line}`);
  outcomes.push(`${cfg.project} ${result.status === 0 ? "ok" : result.error ? result.error.code ?? "failed" : `exit ${result.status}`}`);
}
console.log(outcomes.length ? `ticked ${outcomes.join(", ")}` : "no project has its factory switch on outside schedules.json");
