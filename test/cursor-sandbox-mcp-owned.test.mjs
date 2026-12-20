// A sandboxed Cursor session's bus MCP server must be told a runner owns the session, or request_pr and fetch_origin
// fall back to paths that cannot work inside a sandbox.
//
// lib/surfaces/ops.ts decides "runner-owned" from TEMMO_OWNED in the MCP child's env. Cursor's host MCP env strips it
// on purpose (it marks the harness process), and the sandbox branch did not re-add it, so request_pr answered with a
// Create PR card ("not a runner-owned session") for a sandbox session, and a sandbox has no host branch for that card
// to open. The session could never open its PR. Measured 2026-12-20 on this repo's own session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionMcpServers } from "../runner/adapters/cursor.mjs";

const envOf = (server) => Object.fromEntries(server.env.map((pair) => [pair.name, pair.value]));

test("a sandboxed session's bus MCP server knows a runner owns the session", () => {
  const [bus] = sessionMcpServers({ place: "openshell", project: "demo" });
  assert.equal(envOf(bus).TEMMO_OWNED, "cursor", "request_pr needs this to reach the runner instead of a dead-end card");
  assert.equal(envOf(bus).TEMMO_PROJECT, "demo");
  assert.equal(envOf(bus).TEMMO_PEER, "cursor");
});

test("a host session's bus MCP server is not marked owned", () => {
  // A host session runs in the project checkout with a branch of its own; the runner does not push for it, so the
  // Create PR card is the right answer there and TEMMO_OWNED must not leak in from the harness process's env.
  const [bus] = sessionMcpServers({ place: "folder", project: "demo", env: { PATH: "/usr/bin", TEMMO_OWNED: "cursor" } });
  assert.equal(envOf(bus).TEMMO_OWNED, undefined);
});
