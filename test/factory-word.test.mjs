// The factory's word on project rows and in the header: Scheduled reads as on, because its window starts runs by itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FACTORY_STATES, factoryWord } from "../web/lib/factory-state.js";

test("factoryWord names every state as on, off or draining", () => {
  assert.deepEqual(FACTORY_STATES.map(([id]) => [id, factoryWord(id)]), [
    ["off", "Factory off"], ["draining", "Factory draining"], ["running", "Factory on"], ["scheduled", "Factory on"],
  ]);
});
