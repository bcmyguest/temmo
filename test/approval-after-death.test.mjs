// A phone Allow read after SIGKILL was sent to the harness, but before the kernel ended it, allows nothing.
// The order is forced: the harness runs at idle priority on a CPU another process keeps busy, so it is slow to die.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { decideApproval } from "../lib/approvals.ts";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { isRunning, processStart } from "../lib/process.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const TRIES = 10;
const BASH = { tool_name: "Bash", tool_input: { command: "make deploy" } };
const ALLOW = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "claude", TEMMO_PEERS: "claude,codex", TEMMO_POLL_INTERVAL_MS: "0", stateDir: tempDir(t, "temmo-state-") });
  const cfg = { ...loadConfig(env), session: "aabbccddeeff0011" };
  assert.ok(cfg.stateDir.startsWith(tmpdir() + "/"), "the state folder is scratch");
  const sent = (kind) => fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter((m) => m?.kind === kind);
  // Answers the card with Allow as soon as it is on the bus, after `before` ran.
  const ask = async (proc, before = () => {}) => {
    const cards = sent("approval-view").length;
    const waiting = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: BASH, dialogOpen: true, proc });
    while (sent("approval-view").length === cards) await new Promise(setImmediate);
    before();
    fake.injectVerified(broadcastTopic("demo"), `reply ${sent("approval-view").at(-1).id} allow`);
    return await waiting;
  };
  return { ask, lastEnd: () => sent("approval-end").at(-1).reason };
}

function start(t, command, args) {
  const child = spawn(command, args, { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  return once(child, "spawn").then(() => child);
}

test("an Allow that arrives while the killed harness is still dying ends the card as cancelled", async (t) => {
  const { ask, lastEnd } = await setup(t);
  const cpu = /^Cpus_allowed_list:\s*(\d+)/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
  await start(t, "taskset", ["-c", cpu, process.execPath, "-e", "for (;;);"]);
  let forced = false;
  for (let n = 0; n < TRIES && !forced; n++) {
    const harness = await start(t, "chrt", ["-i", "0", "taskset", "-c", cpu, "sleep", "60"]);
    while (!readFileSync(`/proc/${harness.pid}/cmdline`, "utf8").startsWith("sleep\0")) await new Promise(setImmediate);
    const proc = { pid: harness.pid, start: processStart(harness.pid) };
    const out = await ask(proc, () => process.kill(harness.pid, "SIGKILL"));
    forced = isRunning(proc); // still dying after the answer was read, so the order was the one under test
    assert.deepEqual(out, {});
    assert.equal(lastEnd(), "cancelled");
  }
  assert.ok(forced, "no try read the answer while the harness was still dying");
});

test("an Allow still counts for a live harness, and for one this machine cannot name", async (t) => {
  const { ask, lastEnd } = await setup(t);
  for (const proc of [{ pid: process.pid, start: processStart(process.pid) }, null]) {
    assert.deepEqual(await ask(proc), ALLOW);
    assert.equal(lastEnd(), "allowed");
  }
});
