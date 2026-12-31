// A fake openshell on PATH for deploy/openshell-vm: it logs each argv with the gateway and config folder it was given.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { VM_LAUNCHER } from "../../lib/sandbox-driver.ts";

/** An env in VM mode under `home`; `script` runs first in the fake and may answer a call itself (sh, "$*" is the argv). */
export function vmEnv(home, { script = "", driver = "openshell-driver-vm" } = {}) {
  const bin = path.join(home, "bin");
  const log = path.join(home, "calls.log");
  const kvm = path.join(home, "kvm");
  mkdirSync(bin, { recursive: true });
  writeFileSync(kvm, "");
  writeFileSync(path.join(bin, "openshell"), `#!/bin/sh
echo "$OPENSHELL_GATEWAY|$XDG_CONFIG_HOME|$OPENSHELL_GATEWAY_ENDPOINT|$*" >> '${log}'
${script}
case "$*" in
  "gateway info") echo "  Driver name: ${driver}";;
  "sandbox list"*) echo '{"sandboxes":[]}';;
esac
`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_OPENSHELL_BIN: VM_LAUNCHER, TEMMO_KVM_DEVICE: kvm };
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  return { env, kvm, bin, lines, calls: () => lines().map((line) => line.split("|").slice(3).join("|")) };
}
