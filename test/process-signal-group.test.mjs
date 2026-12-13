// signalGroup reaches every member of a group even where the kernel refuses a group signal, as OpenShell's seccomp does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { signalGroup } from "../lib/process.ts";

// Running and not a zombie: /proc stat's state is the first field after comm.
const alive = (pid) => {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    return text.slice(text.lastIndexOf(")") + 2)[0] !== "Z";
  } catch { return false; }
};

async function until(check, what, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) if (check()) return;
  throw new Error(`timed out waiting for ${what}`);
}

test("signalGroup kills a background member when the group signal is refused with EPERM", async (t) => {
  const child = spawn("sh", ["-c", "sleep 30 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const pgid = Number(child.pid);
  t.after(() => { try { process.kill(-pgid, "SIGKILL"); } catch { /* gone */ } });
  const [chunk] = await once(child.stdout, "data");
  const background = Number(String(chunk).trim());
  assert.ok(alive(background), "the background sleep started");
  const kill = process.kill;
  const refused = [];
  process.kill = (pid, sig) => {
    if (pid < 0) { refused.push(pid); throw Object.assign(new Error("kill EPERM"), { code: "EPERM" }); }
    return kill.call(process, pid, sig);
  };
  try { signalGroup(pgid, "SIGKILL"); } finally { process.kill = kill; }
  assert.deepEqual(refused, [-pgid]);
  await until(() => !alive(background) && !alive(pgid), "the group to exit");
});

test("signalGroup ignores a group that already exited", async () => {
  const child = spawn("true", { detached: true, stdio: "ignore" });
  await once(child, "exit");
  assert.doesNotThrow(() => signalGroup(Number(child.pid), "SIGTERM"));
});
