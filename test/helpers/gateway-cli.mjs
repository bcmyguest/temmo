// A fake openshell whose gateway is down while the file `down` exists; that file holds the CLI's error text.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const NO_GATEWAY = "Error:   × No active gateway.";
export const NO_ANSWER = "Error:   × connect error: transport error";

/** Writes `openshell` and a `systemctl` that knows the gateway's unit only when `unit` is true. */
export function gatewayCli(bin, { problem = "", unit = false } = {}) {
  const down = path.join(bin, "down");
  const asked = path.join(bin, "asked");
  const write = (name, body) => {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  write("openshell", `echo x >> '${asked}'\nif [ -f '${down}' ]; then read -r why < '${down}'; echo "$why" >&2; exit 1; fi\necho '{"sandboxes":[]}'`);
  write("systemctl", `exit ${unit ? 0 : 1}`);
  const set = (text) => (text ? writeFileSync(down, text + "\n") : rmSync(down, { force: true }));
  set(problem);
  return { bin: path.join(bin, "openshell"), set, asked: () => (existsSync(asked) ? readFileSync(asked, "utf8").length / 2 : 0) };
}
