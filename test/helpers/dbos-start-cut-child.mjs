// Child of runner-dbos-start-cut.test.mjs: starts the "factory" team on the DBOS engine and dies while its role's session opens.
import { randomUUID } from "node:crypto";
import { loadConfig } from "../../lib/config.ts";
import { pgUrl } from "../../lib/postgres.ts";
import { openWorkflows } from "../../lib/workflows.ts";
import { createFakeAdapter } from "../../runner/adapters/fake.ts";
import { createRunner } from "../../runner/runner.ts";

const [root, applicationVersion] = process.argv.slice(2);
// node --test globs every file under test/; this one only runs as a spawned child.
if (!root) process.exit(0);
const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
adapter.open = (options) => {
  options.beforeStart(randomUUID());
  process.kill(process.pid, "SIGKILL");
  return new Promise(() => {});
};
const durable = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion, closeWaitMs: 100, resultPollMs: 20 });
const runner = createRunner({ projects: [loadConfig(process.env, { cwd: root })], adapters: new Map([["claude", adapter]]), durable, env: process.env, startGapMs: 0, watch: false, pumpMs: 0 });
await runner.boot();
await runner.startPattern({ project: "demo", name: "factory", task: "Ship it, then hang" });
