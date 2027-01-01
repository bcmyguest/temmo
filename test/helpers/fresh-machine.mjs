// A machine just after setup: defaults.json, no project, and only the commands a test names on its PATH.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProjects } from "../../lib/config.ts";
import { createUi, installUi } from "../../web/server/ui.ts";
import { startFakeNtfy } from "./fake-ntfy.mjs";
import { tempDir } from "./tmp.mjs";

/** commands: name to shell script body. Serves the built web app over an empty HOME; close runs after the test. */
export async function freshMachine(t, { commands = {} } = {}) {
  const home = tempDir(t, "temmo-fresh-");
  const bin = join(home, ".bin");
  const config = join(home, ".config");
  mkdirSync(bin);
  mkdirSync(join(config, "temmo"), { recursive: true });
  for (const name of ["git", "sh"]) symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n");
    chmodSync(join(bin, name), 0o755);
  }
  const fake = await startFakeNtfy();
  writeFileSync(join(config, "temmo", "defaults.json"), JSON.stringify({ url: fake.url, peers: "claude,codex" }));
  const env = { PATH: bin, HOME: home, XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(home, "data"), TEMMO_STATE_DIR: join(home, "state") };
  const ui = installUi(createUi({ projects: [], env, models: async () => ({}), projectsNow: () => loadProjects(env, { host: "operator" }) }));
  const app = createRequire(import.meta.url)("next")({ dir: fileURLToPath(new URL("../../web", import.meta.url)), dev: false, hostname: "127.0.0.1" });
  await app.prepare();
  const server = createServer(app.getRequestHandler()).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await ui.close();
    await app.close();
    await fake.close();
  });
  return {
    home, env, url: `http://127.0.0.1:${server.address().port}`,
    repo(path) {
      mkdirSync(join(home, path), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: join(home, path) });
      return join(home, path);
    },
  };
}
