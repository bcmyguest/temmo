// The new thread's permission pill says what full access reaches: the sandbox, or this machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { permissionName } from "../web/lib/new-session.js";

test("full access names the sandbox or this machine for every harness, and other modes keep their names", () => {
  for (const harness of ["claude", "codex", "cursor", "opencode"]) {
    assert.equal(permissionName("full-access", harness, true), "Full access inside the sandbox");
    assert.equal(permissionName("full-access", harness), "Full access to this machine");
  }
  assert.equal(permissionName("auto", "cursor"), "Smart Auto");
  assert.equal(permissionName("accept-edits", "claude"), "accept-edits");
});
