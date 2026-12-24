// A runner stop waits for a harness child it signalled to finish its own cleanup; systemd kills what is left at the runner's exit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { childExits } from "../runner/adapters/child-exit.ts";

// Says "up" once it can be signalled; on SIGTERM it says "cleaned" and exits only when its stdin closes.
const CHILD = 'process.on("SIGTERM", () => { console.log("cleaned"); process.stdin.on("end", () => process.exit(0)).resume(); }); console.log("up"); setInterval(() => {}, 1000);';

test("childExits resolves only once a signalled child is gone, and at once with none left", async (t) => {
  const child = spawn(process.execPath, ["-e", CHILD], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  child.kill();
  let done = false;
  const waited = childExits([null, undefined, child]).then(() => { done = true; });
  await once(child.stdout, "data");
  assert.equal(done, false, "the child is still cleaning up");
  child.stdin.end();
  await waited;
  assert.equal(child.exitCode, 0);
  await childExits([child]);
});
