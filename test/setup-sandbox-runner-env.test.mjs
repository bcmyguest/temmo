// The setup sandbox check answers through the runner's eyes: for a runner started outside systemd it must read the
// runner's own environment from the pid file the runner writes beside its durable log, not probe with setup's environment.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkSandbox } from "../lib/setup-services.ts";
import { tempDir } from "./helpers/tmp.mjs";

const UP = { works: true, note: "running, started outside systemd; left alone" };

// A runner started by hand: a live process stands for it, its pid in the lock file beside the durable log
// (runner/main.mjs: runner.lock next to runner.db), and systemd without a MainPID for it.
function context(t, { childEnv, which }) {
  const home = tempDir(t, "temmo-setup-sandbox-env-");
  const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { env: childEnv, stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => child.kill());
  const state = path.join(home, ".local", "state", "temmo");
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "runner.lock"), `${child.pid}\n`);
  return {
    env: { HOME: home, PATH: "/bin" }, root: home, pgUp: true, upgrade: null,
    // systemctl answers every query with nothing; any other binary answers a usable sandbox list.
    run: (cmd) => (cmd === "systemctl" ? { code: 0, stderr: "", stdout: "" } : { code: 0, stderr: "", stdout: '{"sandboxes":[]}' }),
    which,
  };
}

test("the sandbox check reads a runner started outside systemd's own environment, and its PATH", { skip: process.platform !== "linux" }, (t) => {
  const ctx = context(t, {
    childEnv: { PATH: "/nowhere" },
    which: (bin, env) => (bin === "systemctl" || (bin === "openshell" && String(env.PATH || "").split(":").includes("/bin")) ? `/bin/${bin}` : ""),
  });
  const part = checkSandbox(ctx, UP);
  assert.equal(part.works, false);
  assert.match(part.note, /^not set up\. The runner does not find \/bin\/openshell: its PATH lacks \/bin$/);
});

test("the sandbox check sees the TEMMO_OPENSHELL_BIN a runner started outside systemd carries, with no systemd at all", { skip: process.platform !== "linux" }, (t) => {
  const ctx = context(t, {
    childEnv: { PATH: "/usr/bin", TEMMO_OPENSHELL_BIN: "/opt/os/bin/openshell" },
    which: () => "",
  });
  const part = checkSandbox(ctx, UP);
  assert.deepEqual(part, { works: true, note: "ready. Sessions you start in a git repo run in it" });
});
