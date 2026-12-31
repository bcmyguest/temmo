// What only a microVM sandbox needs: waiting until it answers, and writing its files to disk.
// lib/sandbox.ts imports this file, so what comes from there is used only inside functions, never at load.
import { setTimeout as delay } from "node:timers/promises";
import { runTool, type Env } from "./run-tool.ts";
import { vmSandboxes } from "./sandbox-driver.ts";
import { execArgv, oneLine } from "./sandbox.ts";

const FLUSH_TIMEOUT_MS = 60_000;
const VM_PROBE_TIMEOUT_MS = 15_000;
const VM_WAIT_MS = 180_000;
const VM_POLL_MS = 1_000;

/**
 * Waits until a VM runs a command. After its gateway was killed a VM is listed as Ready while it is gone, then as
 * Provisioning until it reconnects, and openshell 0.1.9 refuses a stop and a start in that phase (measured 2026-12-31).
 * `restart` recovers a VM in Error.
 */
export async function awaitVm({ openshell, env, name, restart }: { openshell: string; env?: Env; name: string; restart: () => Promise<void> }): Promise<void> {
  const deadline = Date.now() + VM_WAIT_MS;
  for (;;) {
    const probe = await runTool(openshell, execArgv({ openshell, sandbox: name, command: ["true"] }).slice(1), { env, timeoutMs: VM_PROBE_TIMEOUT_MS });
    if (probe.code === 0) return;
    const why = oneLine(probe.stderr) || `exit ${probe.code}`;
    if (Date.now() >= deadline) throw new Error(`VM sandbox ${name} did not come back in ${VM_WAIT_MS / 60_000} minutes; its files are kept (${why})`);
    if (/phase: Error/i.test(why)) await restart();
    await delay(VM_POLL_MS);
  }
}

/** Writes a VM's files to its disk, so a killed gateway cannot lose them; "" when done or not a VM, else why it failed. */
export async function flushSandbox({ openshell, env, name }: { openshell: string; env: Env; name: string }): Promise<string> {
  if (!vmSandboxes(env)) return "";
  const out = await runTool(openshell, execArgv({ openshell, sandbox: name, command: ["sync"] }).slice(1), { env, timeoutMs: FLUSH_TIMEOUT_MS });
  return out.code === 0 ? "" : oneLine(out.stderr) || `exit ${out.code}`;
}
