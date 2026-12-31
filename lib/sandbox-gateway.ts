// The OpenShell gateway: whether it answers, the command that brings it back, and the start place that follows from it.
import { setTimeout as delay } from "node:timers/promises";
import { hostStartsAllowed } from "./config.ts";
import { oneLine, runTool, type Env } from "./sandbox.ts";
import { openshellCommand, VM_GATEWAY_UNIT, VM_LAUNCHER } from "./sandbox-driver.ts";
import { availablePlaces, childEnv, defaultStartPlace, noSandboxReason } from "./sessions/launch.ts";
import type { SessionCfg } from "./sessions/registry.ts";

export type GatewayDown = { reason: string; lead: string; command: string };
export type Gateway = {
  /** The last settled answer: null while the gateway answers, or was never asked. */
  readonly down: GatewayDown | null;
  /** When the last check settled; 0 before the first. */
  readonly checkedAt: number;
  check(): Promise<GatewayDown | null>;
};
export type GatewayOptions = { env: Env; bin?: string; graceMs?: number; retryMs?: number };

export const GATEWAY_DOWN = "OpenShell is installed, but the sandbox is not running";
export const GATEWAY_UNIT = "openshell-gateway";
const NO_GATEWAY = /no active gateway/i;
// The VM launcher's own refusal (deploy/openshell-vm), and the CLI's when the VM gateway was never registered.
const VM_REFUSAL = /VM sandbox: (.*)/;
const VM_UNREGISTERED = /unknown gateway/i;
const VM_REGISTER = "XDG_CONFIG_HOME=~/.config/openshell-vm OPENSHELL_LOCAL_TLS_DIR=~/.local/state/openshell-vm/tls openshell gateway add https://127.0.0.1:17671 --local --name temmo-vm";
const PROBE_TIMEOUT_MS = 10_000;
// A restarting gateway answers again within this time, so a shorter silence is not "down".
const GRACE_MS = 5_000;
const RETRY_MS = 500;

/** The command that brings the gateway back, from the CLI's own error and whether this user has the gateway's unit. */
export function gatewayFix(problem: string, hasUnit: boolean): Pick<GatewayDown, "lead" | "command"> {
  if (NO_GATEWAY.test(problem)) return { lead: "To connect it, run", command: "openshell gateway add https://127.0.0.1:17670 --local --name openshell" };
  if (hasUnit) return { lead: "To start it, run", command: `systemctl --user restart ${GATEWAY_UNIT}` };
  return { lead: "To see what is wrong, run", command: "openshell status" };
}

/** The same for the VM gateway, with what is missing as the reason; it never names the Docker gateway's commands. */
export function vmGatewayDown(problem: string, hasUnit: boolean): GatewayDown {
  const refused = VM_REFUSAL.exec(oneLine(problem))?.[1];
  if (refused) return { reason: `VM sandboxes are on, but ${refused}`, lead: "To check this machine's VM support, run", command: "ls -l /dev/kvm" };
  if (VM_UNREGISTERED.test(problem)) return { reason: "VM sandboxes are on, but their gateway is not registered", lead: "Set it up as docs/vm-sandbox.md says, then run", command: VM_REGISTER };
  const reason = "VM sandboxes are on, but their gateway does not answer";
  if (!hasUnit) return { reason, lead: "Set it up as docs/vm-sandbox.md says. To see what is wrong, run", command: `${VM_LAUNCHER} status` };
  return { reason, lead: "To start it and see why it stopped, run", command: `systemctl --user restart ${VM_GATEWAY_UNIT}; journalctl --user -u ${VM_GATEWAY_UNIT} -n 20` };
}

/** The reason and its command as one clause, for a refusal that is plain text. */
export const gatewayClause = (down: GatewayDown): string => `${down.reason}. ${down.lead}: ${down.command}`;

/** The refusal of a start that must run in the sandbox: it names the fix and offers no host run. */
export const gatewayRefusal = (down: GatewayDown): string => `Not started: ${gatewayClause(down)}`;

/** Asks the gateway behind one openshell CLI. It counts as down once it stays silent for graceMs, and as up at its first answer. */
export function createGateway({ env, bin = "openshell", graceMs = GRACE_MS, retryMs = RETRY_MS }: GatewayOptions): Gateway {
  const vm = bin === VM_LAUNCHER;
  let down: GatewayDown | null = null;
  let checkedAt = 0;
  let asking: Promise<GatewayDown | null> | null = null;
  async function ask(): Promise<GatewayDown | null> {
    const deadline = Date.now() + graceMs;
    for (;;) {
      const list = await runTool(bin, ["sandbox", "list", "-o", "json"], { env, timeoutMs: PROBE_TIMEOUT_MS });
      if (list.code === 0) return null;
      const problem = list.stderr || list.stdout;
      const settled = NO_GATEWAY.test(problem) || (vm && (VM_REFUSAL.test(problem) || VM_UNREGISTERED.test(problem)));
      if (down || settled || Date.now() >= deadline) {
        const unit = await runTool("systemctl", ["--user", "cat", vm ? VM_GATEWAY_UNIT : GATEWAY_UNIT], { env, timeoutMs: PROBE_TIMEOUT_MS });
        if (vm) return vmGatewayDown(problem, unit.code === 0);
        return { reason: GATEWAY_DOWN, ...gatewayFix(problem, unit.code === 0) };
      }
      await delay(retryMs);
    }
  }
  return {
    get down() { return down; },
    get checkedAt() { return checkedAt; },
    check() {
      asking ??= ask().then((answer) => {
        down = answer;
        checkedAt = Date.now();
        return answer;
      }).finally(() => { asking = null; });
      return asking;
    },
  };
}

/**
 * The place of a start that names none, with the gateway asked first: `place` is "" when the start needs a person's yes,
 * and `reason` then says why. `places` are the ones this caller can use (default: the project's).
 */
export async function resolveStartPlace(cfg: Pick<SessionCfg, "project">, harness: string, env: Env, { places = availablePlaces(cfg, env), check = createGateway({ env: childEnv(env), bin: openshellCommand(env) }).check }: { places?: string[]; check?: Gateway["check"] } = {}): Promise<{ place: string; reason: string }> {
  const place = defaultStartPlace(places, harness, env);
  if (!place) return { place, reason: noSandboxReason(cfg, harness, env) };
  const down = place === "openshell" ? await check() : null;
  if (!down) return { place, reason: "" };
  return { place: hostStartsAllowed(env) ? "folder" : "", reason: gatewayClause(down) };
}
