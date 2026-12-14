// Runner Claude sandboxes (aic-cl-*) may read GitHub for the scout pattern; builders and other harnesses get no web rule.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builderPolicy, WEB_HOSTS } from "../lib/builder/policy.ts";
import { ensureSandbox, harnessSandboxName } from "../lib/sandbox.ts";
import { createCliSandbox } from "../runner/adapters/cli-sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);
const CLAUDE = "/sandbox/claude/claude";
const NODE = "/sandbox/tools/node/bin/node";

test("the default builder policy has no web rule", () => {
  assert.equal(builderPolicy({ harness: "claude", binaries: [CLAUDE], ntfyBinaries: [NODE], packages: true, userHosts: [] }).network_policies.web, undefined);
});

test("web: true allows the GitHub hosts read-only over rest for the harness and bus binaries", () => {
  const rule = builderPolicy({ harness: "claude", binaries: [CLAUDE], ntfyBinaries: [NODE], web: true, userHosts: [] }).network_policies.web;
  assert.deepEqual(WEB_HOSTS, ["github.com", "api.github.com", "raw.githubusercontent.com"]);
  assert.deepEqual(rule, {
    name: "web",
    endpoints: WEB_HOSTS.map((host) => ({ host, port: 443, protocol: "rest", access: "read-only" })),
    binaries: [{ path: CLAUDE }, { path: NODE }],
  });
});

// The policy body reapplyPolicy hands `openshell policy set` for one project sandbox of the given harness.
async function appliedPolicy(t, harness, bin) {
  const home = tempDir(t, "temmo-web-policy-");
  const env = { PATH: process.env.PATH, HOME: home, TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json") };
  const name = harnessSandboxName(harness, "demo");
  await ensureSandbox({ openshell: OPENSHELL, env, name });
  const sandbox = createCliSandbox({
    env, harness, label: harness, trailer: "test",
    install: () => ({ local: "/bin/true", file: true, dir: path.dirname(bin), bin, binaries: [bin] }),
  });
  await sandbox.reapplyPolicy(["demo"]);
  return JSON.parse(JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes.find((s) => s.name === name).policy);
}

test("the aic-cl-* session sandbox policy carries the web rule for claude and node", async (t) => {
  const policy = await appliedPolicy(t, "claude", CLAUDE);
  assert.deepEqual(policy.network_policies.web.endpoints.map((e) => [e.host, e.access]), WEB_HOSTS.map((host) => [host, "read-only"]));
  assert.deepEqual(policy.network_policies.web.binaries, [{ path: CLAUDE }, { path: NODE }]);
});

test("the codex session sandbox policy has no web rule", async (t) => {
  const policy = await appliedPolicy(t, "codex", "/sandbox/codex/r/bin/codex");
  assert.equal(policy.network_policies.web, undefined);
});
