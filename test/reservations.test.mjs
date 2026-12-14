import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { listTasks } from "../lib/surfaces/task-view.ts";
import { OPS } from "../lib/surfaces/ops.ts";
import { activeReservations, globsOverlap, readReservations, reservationStoreFile, release, reserve, validGlob } from "../lib/reservations.ts";
import { addTask } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const A = "claude#aaaaaaaaaaaaaaaa";
const B = "claude#bbbbbbbbbbbbbbbb";
const C = "claude#cccccccccccccccc";
const MIN = 60_000;

function envFor(t, prefix) {
  const home = tempDir(t, prefix);
  return { HOME: home, XDG_DATA_HOME: path.join(home, "data"), XDG_CONFIG_HOME: path.join(home, "config") };
}

test("globs overlap when their fixed leading directories agree", () => {
  assert.equal(globsOverlap("lib/tasks.ts", "lib/*.ts"), true);
  assert.equal(globsOverlap("lib/**", "lib/tasks.ts"), true);
  assert.equal(globsOverlap("lib/**", "lib/a/**"), true);
  assert.equal(globsOverlap("lib/tasks.ts", "lib/store.ts"), false);
  assert.equal(globsOverlap("lib/tasks.ts", "test/tasks.ts"), false);
  assert.equal(globsOverlap("lib/a/**", "lib/b/**"), false);
  assert.equal(globsOverlap("web/*.ts", "lib/*.ts"), false);
});

test("a glob must be a relative path with no parent segments", () => {
  assert.equal(validGlob("web/**/*.ts"), null);
  assert.equal(validGlob("docs/tasks.md"), null);
  assert.match(validGlob("/etc/passwd"), /relative/);
  assert.match(validGlob("../lib/x.ts"), /\.\./);
  assert.match(validGlob(""), /empty|required/);
  assert.match(validGlob("a b.ts"), /characters/);
});

test("an exclusive reservation refuses an overlapping one from another session, naming the holder and reason", async (t) => {
  const env = envFor(t, "temmo-resv-");
  const now = Date.parse("2026-12-14T09:00:00Z");
  await reserve("demo", env, { holder: A, glob: "lib/tasks.ts", mode: "exclusive", reason: "fixing the claim race", ttl_minutes: 30 }, now);
  await assert.rejects(
    reserve("demo", env, { holder: B, glob: "lib/**", mode: "exclusive", reason: "refactor", ttl_minutes: 30 }, now + MIN),
    (error) => /lib\/\*\*/.test(error.message) && error.message.includes(A) && error.message.includes("fixing the claim race"),
  );
});

test("shared reservations overlap each other, but a shared request still conflicts with an exclusive one", async (t) => {
  const env = envFor(t, "temmo-resv-shared-");
  const now = Date.parse("2026-12-14T09:00:00Z");
  await reserve("demo", env, { holder: A, glob: "docs/**", mode: "shared", reason: "reading", ttl_minutes: 30 }, now);
  await reserve("demo", env, { holder: B, glob: "docs/*.md", mode: "shared", reason: "reading", ttl_minutes: 30 }, now);
  await reserve("demo", env, { holder: C, glob: "web/**", mode: "exclusive", reason: "ui", ttl_minutes: 30 }, now);
  await assert.rejects(reserve("demo", env, { holder: A, glob: "web/app/*.tsx", mode: "shared", reason: "read", ttl_minutes: 30 }, now), /held by claude#c+/);
});

test("a session never conflicts with its own reservation, and an expired one stops blocking", async (t) => {
  const env = envFor(t, "temmo-resv-expiry-");
  const now = Date.parse("2026-12-14T09:00:00Z");
  await reserve("demo", env, { holder: A, glob: "lib/tasks.ts", mode: "exclusive", reason: "first", ttl_minutes: 1 }, now);
  await reserve("demo", env, { holder: A, glob: "lib/tasks.ts", mode: "exclusive", reason: "again", ttl_minutes: 1 }, now + 1000);
  await assert.rejects(reserve("demo", env, { holder: B, glob: "lib/tasks.ts", mode: "exclusive", reason: "mine", ttl_minutes: 1 }, now + 30 * 1000), /claude#a+/);
  const later = await reserve("demo", env, { holder: B, glob: "lib/tasks.ts", mode: "exclusive", reason: "mine", ttl_minutes: 1 }, now + 2 * MIN);
  assert.equal(later.holder, B);
  assert.deepEqual(readReservations("demo", env, now + 2 * MIN).map((r) => r.holder), [B]);
});

test("release frees the glob for another session, and only the holder can release it", async (t) => {
  const env = envFor(t, "temmo-resv-release-");
  const now = Date.parse("2026-12-14T09:00:00Z");
  await reserve("demo", env, { holder: A, glob: "lib/tasks.ts", mode: "exclusive", reason: "x", ttl_minutes: 30 }, now);
  assert.deepEqual(await release("demo", env, { holder: B, glob: "lib/tasks.ts" }, now), { released: 0 });
  await assert.rejects(reserve("demo", env, { holder: B, glob: "lib/tasks.ts", mode: "exclusive", reason: "y", ttl_minutes: 30 }, now), /claude#a+/);
  assert.deepEqual(await release("demo", env, { holder: A, glob: "lib/tasks.ts" }, now), { released: 1 });
  await reserve("demo", env, { holder: B, glob: "lib/tasks.ts", mode: "exclusive", reason: "y", ttl_minutes: 30 }, now);
});

test("task_list shows each building task's active reservations, and only its own", () => {
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha", status: "building" }, 1);
  addTask(doc, { id: "beta", title: "Beta", status: "building" }, 1);
  addTask(doc, { id: "gamma", title: "Gamma", status: "decided" }, 1);
  const [alpha, beta, gamma] = doc.tasks;
  alpha.owner = A;
  beta.owner = B;
  gamma.owner = A;
  const tasks = doc.tasks;
  const now = 5 * MIN;
  const held = [
    { id: "r1", holder: A, glob: "lib/tasks.ts", mode: "exclusive", reason: "claim", created: 0, expires: 10 * MIN },
    { id: "r2", holder: C, glob: "web/**", mode: "shared", reason: "ui", created: 0, expires: 10 * MIN },
  ];
  const rows = listTasks(tasks, { limit: 10 }, activeReservations(held, now)).tasks;
  const row = (id) => rows.find((r) => r.id === id);
  assert.deepEqual(row("alpha").reservations, [{ glob: "lib/tasks.ts", mode: "exclusive", reason: "claim", expires: 10 * MIN }]);
  assert.equal(row("beta").reservations, undefined);
  assert.equal(row("gamma").reservations, undefined);
  const full = listTasks(tasks, { ids: ["alpha"] }, activeReservations(held, now)).tasks[0];
  assert.equal(full.reservations.length, 1);
});

test("reserve_paths and release_paths are MCP tools", () => {
  for (const name of ["reserve_paths", "release_paths"]) {
    const op = OPS.find((candidate) => candidate.name === name);
    assert.ok(op, name);
    assert.ok(op.surfaces.includes("mcp"));
    assert.ok(op.inputSchema.required.includes("session"));
  }
  assert.ok(reservationStoreFile("demo", { XDG_DATA_HOME: "/tmp/x" }).endsWith(path.join("reservations", "demo.json")));
});
