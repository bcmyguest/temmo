#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
// temmo-runner entry: loads projects and adapters, recovers durable sessions, serves the control socket.
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { loadProjects, stateDir, autoDefaults, autoDeployEnabled } from "../lib/config.ts";
import { autoDeployEntry, readLastDeploy, restartNote } from "../lib/land.ts";
import { HARNESSES } from "./contract.ts";
import { readAcpAgents } from "../lib/acp-agents.ts";
import { acpAdapter } from "./adapters/acp.ts";
import { openWorkflows, resolveWorkflowEngine } from "../lib/workflows.ts";
import { pgReachable, pgUrl } from "../lib/postgres.ts";
import { createRunner } from "./runner.ts";
import { listenControl, runnerSocket } from "./control.ts";
import { loadSchedules, registerSchedules } from "./schedules.ts";
import { reflectEnabled, reflectEveryMs, reflectTick, SWEEP_STEP } from "../lib/reflect.ts";
import { archiveIdleSweepEnabled, archiveIdleDays, DAY_MS } from "../lib/archive-idle.ts";
import { archiveIdleTick, ARCHIVE_IDLE_SCHEDULE, ARCHIVE_IDLE_STEP } from "../lib/archive-idle-sweep.ts";
import { limitPlanTick, LIMIT_PLAN_SCHEDULE, LIMIT_PLAN_STEP } from "../lib/limit-plan-tick.ts";
import { startTaskWakes } from "./task-wake.ts";
import { acquireLock } from "./lock.ts";
import { factoriesEntry } from "../lib/factory-ticks.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_REFRESH_MS = 60_000;

/** The durable log path: TEMMO_RUNNER_DB, else <state dir>/runner.db. */
export const runnerDb = (env = process.env) => env.TEMMO_RUNNER_DB || join(stateDir(env), "runner.db");

/** Imports runner/adapters/<harness>.ts (.js in the built package, else .mjs) for each name; a missing module is skipped and reported. acp adds the configured ACP agents. */
export async function loadAdapters(names, { dir = join(HERE, "adapters"), env = process.env, log = () => {}, acp = false } = {}) {
  const adapters = new Map();
  for (const harness of names) {
    if (!HARNESSES.includes(harness)) { log(`unknown harness ${harness}`); continue; }
    let factory;
    try {
      const file = [".ts", ".js"].map((ext) => join(dir, harness + ext)).find((path) => existsSync(path)) ?? join(dir, `${harness}.mjs`);
      ({ default: factory } = await import(pathToFileURL(file).href));
    } catch (error) {
      if (error.code === "ERR_MODULE_NOT_FOUND") { log(`no ${harness} adapter yet`); continue; }
      throw error;
    }
    const adapter = factory({ env, stateDir: stateDir(env) });
    if (adapter?.harness !== harness) throw new Error(`adapters/${harness}.mjs returned no ${harness} adapter`);
    adapters.set(harness, adapter);
  }
  // One adapter per ACP agent the operator configured; a refused entry or file is reported and starts nothing.
  const registry = acp ? readAcpAgents(env) : { agents: [], problems: [] };
  for (const problem of registry.problems) log(problem);
  for (const agent of registry.agents) adapters.set(agent.name, acpAdapter(agent)({ env }));
  return adapters;
}

/** Runs the service until SIGTERM or SIGINT. */
export async function main(env = process.env) {
  const log = (message) => process.stderr.write(`temmo-runner: ${message}\n`);
  // "runner" names only the base config; sessions publish as their harness.
  const projects = loadProjects(env, { host: "runner" });
  if (!projects.length) log("no enabled project; serving the control socket only");
  const names = env.TEMMO_RUNNER_HARNESSES === "none" ? [] : String(env.TEMMO_RUNNER_HARNESSES || HARNESSES.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const adapters = await loadAdapters(names, { dir: env.TEMMO_RUNNER_ADAPTER_DIR || join(HERE, "adapters"), env, log, acp: env.TEMMO_RUNNER_HARNESSES !== "none" });
  const db = runnerDb(env);
  mkdirSync(dirname(db), { recursive: true, mode: 0o700 });
  const release = acquireLock(join(dirname(db), "runner.lock"));
  let durable;
  let runner;
  let control;
  try {
    // "dbos" runs the workflows on Postgres (temmo postgres up), the default; "sqlite" is the local durable log.
    const engine = resolveWorkflowEngine(env, autoDefaults(env));
    if (engine === "dbos" && !(await pgReachable(env))) {
      const error = new Error(`Postgres is not reachable on ${env.TEMMO_PG_HOST || "127.0.0.1"}:${env.TEMMO_PG_PORT || "5432"}: run temmo postgres up, or set TEMMO_WORKFLOW_ENGINE=sqlite`);
      error.plain = true;
      throw error;
    }
    durable = await openWorkflows({ engine, file: db, log, ...(engine === "dbos" ? { pgUrl: pgUrl(env) } : {}) });
    // Registered before boot so PENDING ticks recover with the sessions; invalid entries are reported, not fatal.
    const { entries: configured, errors } = loadSchedules(env);
    // Built in: "factories" ticks every project whose factory switch is on; auto-deploy exists only when autoDeploy is on (TEMMO_AUTO_DEPLOY or defaults.json).
    const builtIn = [factoriesEntry({ checkout: join(HERE, "..") }), ...(autoDeployEnabled(env) ? [autoDeployEntry()] : [])];
    const entries = [...configured, ...builtIn.filter((entry) => !configured.some((item) => item.name === entry.name))];
    for (const error of errors) log(`schedule skipped: ${error}`);
    const schedules = registerSchedules(durable, entries, { env, log });
    // The Harness² reflector sweeps ended sessions into the lesson library (lib/reflect.ts, docs/harness-improvement.md).
    if (reflectEnabled(env)) {
      durable.scheduled("reflect", { everyMs: reflectEveryMs(env), firstStep: SWEEP_STEP }, reflectTick({ env, log }));
      schedules.push("reflect");
    }
    // The daily idle archive sweep archives threads idle for archiveIdleDays days, once a day per project
    // (lib/archive-idle.ts, docs/threads.md "Archive idle threads"); off until defaults.json enables it.
    if (archiveIdleSweepEnabled(env) && archiveIdleDays(env) > 0) {
      durable.scheduled(ARCHIVE_IDLE_SCHEDULE, { everyMs: DAY_MS, firstStep: ARCHIVE_IDLE_STEP }, archiveIdleTick({ env, log, projects }));
      schedules.push(ARCHIVE_IDLE_SCHEDULE);
    }
    // Wait-for-reset plans: every minute, a due plan sends each of its sessions the continuation message
    // (lib/limit-plan-tick.ts, docs/phone-ui.md "Wait for reset").
    durable.scheduled(LIMIT_PLAN_SCHEDULE, { everyMs: 60_000, firstStep: LIMIT_PLAN_STEP }, limitPlanTick({ env, log, projects }));
    schedules.push(LIMIT_PLAN_SCHEDULE);
    runner = createRunner({ projects, adapters, durable, env, log, scheduleErrors: errors, scheduleEntries: entries });
    const recovered = await runner.boot();
    // Serve the socket before any tick can start, so a failed bind starts nothing.
    control = await listenControl(runner, runnerSocket(env));
    await durable.startSchedules();
    startTaskWakes(entries, runner, { env, log });
    // The deploy that restarted this runner never sees its own tick logged; the new runner reports the restart.
    let note = null;
    try { note = restartNote(readLastDeploy(env), Date.now()); } catch { /* an unreadable record names no restart */ }
    if (note) log(note);
    // A project registered after boot (the UI's open-repo) joins without a restart.
    setInterval(() => {
      try { for (const name of runner.addProjects(loadProjects(env, { host: "runner" }))) log(`project added: ${name}`); }
      catch (error) { log(`project refresh failed: ${error.message}`); }
    }, PROJECT_REFRESH_MS).unref();
    log(`listening on ${control.path}; adapters ${[...adapters.keys()].join(", ") || "none"}; recovered ${recovered.length} session(s); schedules ${schedules.join(", ") || "none"}`);
  } catch (error) {
    await control?.close();
    if (runner) await runner.stop();
    else await durable?.close();
    release();
    if (error.plain) {
      log(error.message);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await control.close();
    await runner.stop();
    release();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
