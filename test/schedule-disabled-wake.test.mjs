import test, { after } from "node:test";
import assert from "node:assert/strict";
import { startTaskWakes } from "../runner/task-wake.ts";
import { tempDir } from "./helpers/tmp.mjs";

const runner = { runSchedule: async () => { throw new Error("must not run"); } };
const env = () => ({ HOME: tempDir({ after }, "temmo-disabled-wake-"), PATH: process.env.PATH });

test("a disabled schedule with wakeOnTasks does not watch the task store", () => {
  const stops = startTaskWakes([{ name: "off", wakeOnTasks: "demo", disabled: true }], runner, { env: env(), everyMs: 60_000 });
  assert.deepEqual(stops, []);
});

test("an enabled schedule with wakeOnTasks still watches the task store", () => {
  const stops = startTaskWakes([{ name: "on", wakeOnTasks: "demo" }, { name: "off", wakeOnTasks: "demo", disabled: true }], runner, { env: env(), everyMs: 60_000 });
  assert.equal(stops.length, 1);
  stops.forEach((stop) => stop());
});
