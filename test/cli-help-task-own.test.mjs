import assert from "node:assert/strict";
import { test } from "node:test";
import { runCli } from "../lib/cli.ts";
import { quietEnv } from "./helpers/surface-env.mjs";

// The task CLI accepts `task own <id> none` (lib/task-cli.ts USAGE.own); the top-level help must list it too.
test("temmo help lists task own with the none option", { timeout: 20000 }, async () => {
  let stdout = "";
  await runCli(["help"], {
    env: quietEnv(),
    agent: false,
    readStdin: async () => "",
    stdout: { write: (s) => { stdout += s; } },
    stderr: { write: () => {} },
  });
  assert.ok(stdout.includes("task own <id> <session-address|none>"), "help omits the none option for task own");
});
