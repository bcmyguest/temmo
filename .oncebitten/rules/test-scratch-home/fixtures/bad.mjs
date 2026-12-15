// test/pi-openshell.test.mjs before the fix: the adapter's env has no HOME, so the sandbox policy read the operator's sandbox-hosts.json.
import { test } from "node:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPiAdapter } from "../runner/adapters/pi.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("place openshell runs pi through the sandbox box", async (t) => {
  const dir = tempDir(t, "temmo-pi-box-");
  const env = { PATH: process.env.PATH, FAKE_PI_LOG: join(dir, "pi.log") };
  const adapter = createPiAdapter({ env, stateDir: dir });
  const live = { PATH: process.env.PATH, HOME: homedir() };
  const own = join(homedir(), ".codex", "auth.json");
  return [adapter, live, own];
});
