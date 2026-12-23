// On 2026-12-21 the services ran a tree under /tmp. A reboot emptied /tmp, the deploy link pointed at nothing, and systemd
// restarted the runner 95 times in 4 minutes until someone deployed again. The deploy now says so when it happens.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bootWarning, DROP_IN } from "../lib/deploy-tree.ts";
import { deploy } from "../lib/land-cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("a tree in a directory that a reboot empties gets a warning that names the way back", () => {
  for (const tree of ["/tmp/dbg/temmo/deploy-main-552c", "/dev/shm/tree", "/run/user/1000/tree"]) {
    assert.match(bootWarning(tree), /reboot/, tree);
    assert.match(bootWarning(tree), /temmo deploy --main/, tree);
  }
});

test("a tree that survives a reboot gets none", () => {
  for (const tree of ["/home/b/.cache/temmo-deploy/feat/x", "/home/b/tmp/tree", "/tmpfiles/tree", "/var/tmp/tree"]) assert.equal(bootWarning(tree), "", tree);
});

test("the deploy's own report carries the warning", async (t) => {
  const root = realpathSync(tempDir(t, "deploy-temporary-tree-"));
  const [host, tree] = ["host", "tree"].map((name) => join(root, name));
  for (const dir of [host, tree]) {
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  }
  writeFileSync(join(tree, "package.json"), JSON.stringify({ name: "@temmo/cli" }));
  for (const service of ["temmo-bus", "temmo-ui", "temmo-runner"]) {
    mkdirSync(join(root, "config", "systemd", "user", `${service}.service.d`), { recursive: true });
    writeFileSync(join(root, "config", "systemd", "user", `${service}.service.d`, DROP_IN), "[Service]\n");
  }
  const run = async (file, argv, { cwd } = {}) => {
    const answers = { "rev-parse": argv[1] === "--show-toplevel" ? `${cwd}\n` : `${"3".repeat(40)}\n`, "symbolic-ref": "feat/path\n" };
    return { status: 0, stdout: file === "git" ? answers[argv[0]] ?? "" : "", stderr: "" };
  };
  let output = "";
  const write = (m) => { output += m; };
  const status = await deploy(["--from", tree], {
    env: { HOME: root, TEMMO_STATE_DIR: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_RUNNER_SOCKET: join(root, "no-runner.sock") },
    run, hostCheckout: host, npm: ["npm"], nodePath: "/usr/bin/node", inflight: async () => [], out: { write }, err: { write }, publish: async () => {},
  });
  assert.equal(status, 0, output);
  assert.equal(/reboot/.test(output), bootWarning(tree) !== "", output);
  assert.match(output, /deployed feat\/path/);
});
