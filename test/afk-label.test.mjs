import assert from "node:assert/strict";
import { test } from "node:test";
import { afkLabel } from "../web/lib/afk-state.ts";

test("the AFK label reads AFK... until the mode is known", () => {
  assert.equal(afkLabel(undefined), "AFK…");
  assert.equal(afkLabel("off"), "AFK off");
  assert.equal(afkLabel("on"), "Away");
  assert.equal(afkLabel("auto", "risky"), "Away, auto risky");
});

