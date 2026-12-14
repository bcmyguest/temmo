// The factory switch's confirm copy (Home confirm S3): turning on and off each say what the switch does, and off says it
// does not stop runs already going.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factoryConfirmCopy } from "../web/app/factory-confirm.ts";

test("turning the factory on names the project and says runs already going are not affected", () => {
  const copy = factoryConfirmCopy("demo", true);
  assert.equal(copy.title, "Turn the factory on in demo?");
  assert.match(copy.body, /next tick may start new runs/);
  assert.match(copy.body, /already going are not affected/);
  assert.equal(copy.action, "Turn on");
});

test("turning the factory off names the project and says the tick skips it and runs already going are not stopped", () => {
  const copy = factoryConfirmCopy("demo", false);
  assert.equal(copy.title, "Turn the factory off in demo?");
  assert.match(copy.body, /skips this project/);
  assert.match(copy.body, /does not stop runs already going/);
  assert.equal(copy.action, "Turn off");
});
