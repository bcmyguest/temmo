// Advisory path reservations: glob overlap, the refusal that names the holder and reason, expiry, release by the holder,
// the store round trip, and the reservations task_list shows on a building task.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  RESERVATION_TTL_DEFAULT_MS, ReservationRefusedError, globsOverlap, literalPrefix, releaseGlob, reserveGlob, reservationProblem, validGlob,
} from "../lib/reservations.ts";
import { createFileBackend, readStore, validateTasks } from "../lib/tasks.ts";
import { listTasks } from "../lib/surfaces/task-view.ts";
import { tempDir } from "./helpers/tmp.mjs";

const A = "claude#6829ab28460d51c4";
const B = "claude#7139c7ba7e9a9002";
const MIN = 60_000;

test("validGlob accepts repo path globs and refuses escapes and empty segments", () => {
  for (const g of ["src/**", "src/a.ts", "docs/*.md", "lib/{a,b}.ts"]) assert.equal(validGlob(g), true, g);
  for (const g of ["/etc/passwd", "a/../b", "a//b", "", "src/", "a b.ts", "a\\b"]) assert.equal(validGlob(g), false, JSON.stringify(g));
});

test("literalPrefix stops at the first wildcard segment", () => {
  assert.deepEqual(literalPrefix("src/lib/*.ts"), ["src", "lib"]);
  assert.deepEqual(literalPrefix("src/a.ts"), ["src", "a.ts"]);
  assert.deepEqual(literalPrefix("src/**"), ["src"]);
  assert.deepEqual(literalPrefix("*.md"), []);
});

test("globsOverlap is true when one literal prefix contains the other and false for disjoint trees", () => {
  assert.equal(globsOverlap("src/**", "src/lib/x.ts"), true);
  assert.equal(globsOverlap("src/*.ts", "src/lib/x.ts"), true);
  assert.equal(globsOverlap("docs/a.md", "docs/a.md"), true);
  assert.equal(globsOverlap("src/a/*.ts", "src/b/*.ts"), false);
  assert.equal(globsOverlap("docs/a.md", "docs/b.md"), false);
});

test("an exclusive reservation refuses an overlapping one from another session, with holder and reason", () => {
  const now = 1_000_000;
  const first = reserveGlob([], { glob: "src/**", mode: "exclusive", holder: A, reason: "refactor the store", ttlMs: 10 * MIN }, now);
  assert.throws(
    () => reserveGlob(first.list, { glob: "src/lib/x.ts", mode: "exclusive", holder: B, reason: "fix x", ttlMs: MIN }, now + 1),
    (err) => err instanceof ReservationRefusedError && err.message.includes(A) && err.message.includes("refactor the store"),
  );
});

test("a shared reservation is refused against an exclusive one, and two shared reservations coexist", () => {
  const now = 1_000_000;
  const excl = reserveGlob([], { glob: "docs/**", mode: "exclusive", holder: A, reason: "rewrite docs", ttlMs: MIN }, now);
  assert.throws(() => reserveGlob(excl.list, { glob: "docs/a.md", mode: "shared", holder: B, reason: "read", ttlMs: MIN }, now), ReservationRefusedError);
  const sharedA = reserveGlob([], { glob: "docs/**", mode: "shared", holder: A, reason: "read", ttlMs: MIN }, now);
  const sharedB = reserveGlob(sharedA.list, { glob: "docs/a.md", mode: "shared", holder: B, reason: "read", ttlMs: MIN }, now);
  assert.equal(sharedB.list.length, 2);
});

test("the same holder never conflicts with itself, and disjoint globs never conflict", () => {
  const now = 1_000_000;
  const first = reserveGlob([], { glob: "src/**", mode: "exclusive", holder: A, reason: "one", ttlMs: MIN }, now);
  assert.doesNotThrow(() => reserveGlob(first.list, { glob: "src/lib/x.ts", mode: "exclusive", holder: A, reason: "two", ttlMs: MIN }, now));
  assert.doesNotThrow(() => reserveGlob(first.list, { glob: "tests/**", mode: "exclusive", holder: B, reason: "three", ttlMs: MIN }, now));
});

test("an expired reservation stops blocking without anyone acting", () => {
  const now = 1_000_000;
  const first = reserveGlob([], { glob: "src/**", mode: "exclusive", holder: A, reason: "short", ttlMs: MIN }, now);
  assert.doesNotThrow(() => reserveGlob(first.list, { glob: "src/a.ts", mode: "exclusive", holder: B, reason: "after", ttlMs: MIN }, now + MIN));
});

test("release is the holder's alone; a released glob stops blocking", () => {
  const now = 1_000_000;
  const first = reserveGlob([], { glob: "src/**", mode: "exclusive", holder: A, reason: "hold", ttlMs: MIN }, now);
  assert.throws(() => releaseGlob(first.list, first.reservation.id, B, now + 1), /held by/);
  const after = releaseGlob(first.list, first.reservation.id, A, now + 1);
  assert.equal(after.length, 0);
  assert.doesNotThrow(() => reserveGlob(after, { glob: "src/a.ts", mode: "exclusive", holder: B, reason: "free now", ttlMs: MIN }, now + 2));
});

test("a ttl above the 24 hour cap is refused and the default is 30 minutes", () => {
  assert.throws(() => reserveGlob([], { glob: "a/**", mode: "shared", holder: A, reason: "long", ttlMs: 25 * 60 * MIN }, 0), /ttl/);
  const { reservation } = reserveGlob([], { glob: "a/**", mode: "shared", holder: A, reason: "default", }, 0);
  assert.equal(reservation.expiresAt, RESERVATION_TTL_DEFAULT_MS);
});

test("reservationProblem flags a stored reservation that is malformed", () => {
  const good = { id: "r1", glob: "src/**", mode: "exclusive", holder: A, reason: "x", createdAt: 1, expiresAt: 2 };
  assert.equal(reservationProblem(good), null);
  assert.match(reservationProblem({ ...good, mode: "any" }), /mode/);
  assert.match(reservationProblem({ ...good, holder: "someone" }), /holder/);
  assert.match(reservationProblem({ ...good, expiresAt: 0 }), /times/);
});

test("the file store persists reservations, refuses without writing, and validates on read", async (t) => {
  const dir = tempDir(t, "temmo-reserve-");
  const file = join(dir, "demo.json");
  const backend = createFileBackend(file);
  const r = await backend.reserve({ glob: "src/**", mode: "exclusive", holder: A, reason: "store test", ttlMs: MIN }, 1_000_000);
  assert.equal(backend.reservations().length, 1);
  await assert.rejects(backend.reserve({ glob: "src/a.ts", mode: "shared", holder: B, reason: "blocked", ttlMs: MIN }, 1_000_001), ReservationRefusedError);
  assert.equal(backend.reservations().length, 1, "a refused reservation writes nothing");
  await backend.release(r.id, A, 1_000_002);
  assert.equal(backend.reservations().length, 0);
  // A malformed reservation in the file makes the store invalid, as any other bad field does.
  const doc = readStore(file);
  doc.reservations = [{ id: "bad", glob: "../x", mode: "exclusive", holder: A, reason: "x", createdAt: 1, expiresAt: 2 }];
  assert.throws(() => validateTasks(doc), /glob/);
});

test("task_list shows a building task's active reservations, and only while they are active", () => {
  const now = 1_000_000;
  const tasks = [
    { id: "lane-task", title: "Lane task", priority: "P1", status: "building", owner: A, blockers: [], progress: [] },
    { id: "idle-task", title: "Idle task", priority: "P1", status: "open", blockers: [], progress: [] },
  ];
  const held = reserveGlob([], { glob: "lib/**", mode: "exclusive", holder: A, reason: "lane work", ttlMs: MIN }, now).list;
  const shown = listTasks(tasks, { limit: 30 }, held, now).tasks.find((row) => row.id === "lane-task");
  assert.equal(shown.reservations.length, 1);
  assert.equal(shown.reservations[0].glob, "lib/**");
  assert.equal(shown.reservations[0].reason, "lane work");
  assert.equal(listTasks(tasks, { limit: 30 }, held, now + 2 * MIN).tasks.find((row) => row.id === "lane-task").reservations, undefined);
  assert.equal(listTasks(tasks, { limit: 30 }, held, now).tasks.find((row) => row.id === "idle-task").reservations, undefined);
});
