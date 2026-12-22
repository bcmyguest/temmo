// Two network rules may not overlap on a host:port with conflicting metadata: OpenShell rejects the policy
// (measured 2026-12-21: host-providers vs personal on host.openshell.internal:13305, allow_encoded_slash
// false vs true, sandbox creation failed). The adapters drop endpoints sandbox-hosts.json already covers,
// so a personal host naming a provider port no longer ambiguates it. These tests run against a scratch HOME;
// the operator's live sandbox-hosts.json never decides a result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { opencodePolicy } from "../runner/adapters/opencode-sandbox.ts";
import { piPolicy } from "../runner/adapters/pi-sandbox.ts";
import { NODE_IN } from "../lib/sandbox-app.ts";
import { uncoveredEndpoints } from "../lib/builder/policy.ts";
import { tempDir } from "./helpers/tmp.mjs";

/** Points HOME at a fresh dir whose sandbox-hosts.json lists `specs`; restored when the test ends. */
function scratchHome(t, specs) {
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  const home = tempDir(t, "temmo-policy-home-");
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, ".config");
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const dir = path.join(process.env.XDG_CONFIG_HOME, "temmo");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "sandbox-hosts.json"), `${JSON.stringify({ hosts: specs })}\n`);
}

/** Every host:port sits in at most one rule: the invariant OpenShell's endpoint-ambiguity check enforces. */
function assertNoEndpointOverlap(policy, what) {
  const seen = new Map();
  for (const [key, rule] of Object.entries(policy.network_policies)) {
    for (const e of rule.endpoints ?? []) {
      const spec = `${e.host}:${e.port}`;
      assert.ok(!seen.has(spec), `${what}: ${spec} is in both '${seen.get(spec)}' and '${key}'`);
      seen.set(spec, key);
    }
  }
}

test("opencodePolicy drops a provider port sandbox-hosts.json already lists", (t) => {
  scratchHome(t, ["host.openshell.internal:13305", "www.youtube.com"]);
  const policy = opencodePolicy([8731, 13305]);
  assert.deepEqual(policy.network_policies.host_providers.endpoints.map((e) => `${e.host}:${e.port}`), ["host.openshell.internal:8731"]);
  assert.deepEqual(policy.network_policies.personal.endpoints.map((e) => `${e.host}:${e.port}`), ["host.openshell.internal:13305", "www.youtube.com:443"]);
  assert.equal(policy.network_policies.personal.endpoints[0].allow_encoded_slash, true);
  assertNoEndpointOverlap(policy, "opencodePolicy");
});

test("opencodePolicy keeps every provider port when no personal host covers it", (t) => {
  scratchHome(t, []);
  const policy = opencodePolicy([8731, 13305]);
  assert.deepEqual(policy.network_policies.host_providers.endpoints.map((e) => `${e.host}:${e.port}`), ["host.openshell.internal:8731", "host.openshell.internal:13305"]);
  assert.equal(policy.network_policies.personal, undefined);
  assertNoEndpointOverlap(policy, "opencodePolicy");
});

test("a provider on the bus port is covered by the bus rule, not duplicated into host-providers", (t) => {
  scratchHome(t, []);
  const policy = opencodePolicy([8794]);
  assert.equal(policy.network_policies.host_providers, undefined);
  assertNoEndpointOverlap(policy, "opencodePolicy");
});

test("piPolicy drops provider ports and hosts sandbox-hosts.json already lists", (t) => {
  scratchHome(t, ["host.openshell.internal:13305", "api.example.com"]);
  const policy = piPolicy({ ports: [8731, 13305], hosts: ["api.example.com"] });
  assert.deepEqual(policy.network_policies.pi_providers.endpoints.map((e) => `${e.host}:${e.port}`), ["host.openshell.internal:8731"]);
  assertNoEndpointOverlap(policy, "piPolicy");
});

test("piPolicy keeps every provider endpoint when no personal host covers it", (t) => {
  scratchHome(t, []);
  const policy = piPolicy({ ports: [8731], hosts: ["api.example.com"] });
  assert.deepEqual(policy.network_policies.pi_providers.endpoints.map((e) => `${e.host}:${e.port}`), ["host.openshell.internal:8731", "api.example.com:443"]);
  assertNoEndpointOverlap(policy, "piPolicy");
});

test("uncoveredEndpoints keeps an endpoint a rule covers without the caller's binaries", () => {
  // Dropping would take the endpoint away from the caller's binary, so only a rule that grants the same
  // binaries makes an endpoint redundant.
  const policy = { network_policies: { other: { name: "other", endpoints: [{ host: "host.openshell.internal", port: 13305 }], binaries: [{ path: "/some/other/binary" }] } } };
  const kept = uncoveredEndpoints(policy, [NODE_IN], [{ host: "host.openshell.internal", port: 13305, protocol: "rest", access: "full" }]);
  assert.deepEqual(kept.map((e) => e.port), [13305]);
});
