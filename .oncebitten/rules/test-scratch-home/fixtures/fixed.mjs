// The same test with a scratch home: the policy sees only the hosts the test writes.
import { test } from "node:test";
import { join } from "node:path";
import { createPiAdapter } from "../runner/adapters/pi.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("place openshell runs pi through the sandbox box", async (t) => {
  const dir = tempDir(t, "temmo-pi-box-");
  const home = tempDir(t, "temmo-pi-home-");
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), FAKE_PI_LOG: join(dir, "pi.log") };
  const adapter = createPiAdapter({ env, stateDir: dir });
  const own = join(home, ".codex", "auth.json");
  return [adapter, own];
});
