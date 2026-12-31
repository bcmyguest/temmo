// Which OpenShell driver runs the sandboxes: Docker containers (the default), or microVMs on a second gateway.
// In VM mode every openshell call goes through deploy/openshell-vm, which reaches only that gateway and refuses otherwise.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The openshell stand-in for VM mode; TEMMO_OPENSHELL_BIN naming it is what "VM mode" means to the rest of the code. */
export const VM_LAUNCHER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy", "openshell-vm");
export const VM_GATEWAY_UNIT = "temmo-vm-gateway";
const DEFAULT_DRIVER = "docker";

/** Whether this env's sandboxes are microVMs. */
export const vmSandboxes = (env: NodeJS.ProcessEnv = process.env): boolean => env.TEMMO_OPENSHELL_BIN === VM_LAUNCHER;

/** The openshell command for a caller whose child env drops TEMMO_*: the VM launcher in VM mode, else the one on PATH. */
export const openshellCommand = (env: NodeJS.ProcessEnv = process.env): string => (vmSandboxes(env) ? VM_LAUNCHER : "openshell");

/** The folder of the VM gateway's own config and CLI registration, apart from the Docker gateway's. */
export const vmConfigDir = (configHome: string): string => path.join(configHome, "openshell-vm");

/** defaults.json sandboxDriver as written; "docker" when the file or the key is missing. */
function driverSetting(defaultsFile: string): string {
  let text: string;
  try { text = readFileSync(defaultsFile, "utf8"); } catch { return DEFAULT_DRIVER; }
  // Broken JSON must not stop a CLI from loading, nor turn a VM setting back into Docker.
  try { return String(JSON.parse(text)?.sandboxDriver ?? DEFAULT_DRIVER); } catch { return text.includes('"sandboxDriver"') ? "unreadable" : DEFAULT_DRIVER; }
}

/**
 * Points this process at the VM launcher when defaults.json asks for VMs. Any value but "docker" does so, and the launcher
 * refuses one it does not know, so a typo never runs a session in a container.
 */
export function applySandboxDriver(env: NodeJS.ProcessEnv, defaultsFile: string): void {
  const driver = driverSetting(defaultsFile);
  if (driver !== DEFAULT_DRIVER) {
    env.TEMMO_OPENSHELL_BIN = VM_LAUNCHER;
    env.TEMMO_SANDBOX_DRIVER = driver;
  } else if (vmSandboxes(env)) {
    // Inherited from a process started before the setting went back to Docker.
    delete env.TEMMO_OPENSHELL_BIN;
    delete env.TEMMO_SANDBOX_DRIVER;
  }
}
