// Grok Build runs Claude plugin hooks and reports `field 'async' is not supported, so the hook runs without it`
// (measured 2026-12-20, agent-host 2.0.25, `grok inspect` -> Hook Load Errors). It then runs the hook synchronously,
// so an activity hook that Claude fires and forgets becomes a blocking call on every tool use. An activity hook must
// therefore carry a timeout of its own: without one, Grok's default decides how long a tool call waits.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const claude = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks/hooks.json"), "utf8")).hooks;

test("every async activity hook also bounds its run with a timeout", () => {
  const unbounded = [];
  for (const [event, groups] of Object.entries(claude)) {
    for (const group of groups) {
      for (const hook of group.hooks ?? []) {
        if (hook.async === true && hook.timeout === undefined) unbounded.push(`${event}: ${hook.command}`);
      }
    }
  }
  assert.deepEqual(unbounded, [], "a harness that ignores `async` (Grok Build) would run these synchronously and unbounded");
});

test("the timeouts stay short enough that a dropped async flag cannot stall a tool call", () => {
  for (const [event, groups] of Object.entries(claude)) {
    for (const group of groups) {
      for (const hook of group.hooks ?? []) {
        if (hook.async !== true) continue;
        assert.ok(typeof hook.timeout === "number" && hook.timeout > 0 && hook.timeout <= 10,
          `${event} timeout ${hook.timeout} is not a short bound`);
      }
    }
  }
});
