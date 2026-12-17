// lib/builder/stage.ts toolSources, cut to the auth lookups (a CODEX_HOME without a login fell back to the real ~/.codex).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function authSources(env: NodeJS.ProcessEnv) {
  const home = env.HOME || homedir();
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  return {
    cursorAuth: [join(configHome, "cursor", "auth.json"), join(home, ".cursor", "auth.json")].find((p) => existsSync(p)) || "",
    codexAuth: [join(codexHome, "auth.json"), join(homedir(), ".codex", "auth.json")].find((p) => existsSync(p)) || "",
  };
}
