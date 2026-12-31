import assert from "node:assert/strict";
import { test, after } from "node:test";
import { threadWatchApi } from "../web/server/thread-watch-api.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ORIGIN = "https://ui.example.test";
const T = "th_0123456789abcdef";
const tmp = () => tempDir({ after }, "temmo-watch-api-");

function env() {
  return { TEMMO_STATE_DIR: tmp(), TEMMO_UI_ORIGIN: ORIGIN };
}

const post = (body, origin = ORIGIN) => new Request("http://ui.invalid/api/thread-watch", {
  method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const get = (query = "") => new Request("http://ui.invalid/api/thread-watch" + query, { method: "GET" });

test("POST asks for a thread's watch from the same origin and GET lists it", async () => {
  const e = env();
  const asked = await threadWatchApi(post({ project: "demo", thread: T, watch: true }), e);
  assert.equal(asked.status, 200);
  assert.deepEqual(await asked.json(), { watching: true });
  const listed = await threadWatchApi(get("?project=demo"), e);
  assert.deepEqual(await listed.json(), { threads: [T] });
  assert.deepEqual(await (await threadWatchApi(get("?project=other"), e)).json(), { threads: [] });
});

test("POST with watch false cancels it", async () => {
  const e = env();
  await threadWatchApi(post({ project: "demo", thread: T, watch: true }), e);
  assert.deepEqual(await (await threadWatchApi(post({ project: "demo", thread: T, watch: false }), e)).json(), { watching: false });
  assert.deepEqual(await (await threadWatchApi(get("?project=demo"), e)).json(), { threads: [] });
});

test("POST from another origin is refused and stores nothing", async () => {
  const e = env();
  const res = await threadWatchApi(post({ project: "demo", thread: T, watch: true }, "https://evil.example"), e);
  assert.equal(res.status, 403);
  assert.deepEqual(await (await threadWatchApi(get("?project=demo"), e)).json(), { threads: [] });
});

test("POST with a bad thread id or a missing flag is refused", async () => {
  const e = env();
  assert.equal((await threadWatchApi(post({ project: "demo", thread: "../x", watch: true }), e)).status, 400);
  assert.equal((await threadWatchApi(post({ project: "demo", thread: T }), e)).status, 400);
});

test("GET without a project is refused, and other methods are refused", async () => {
  const e = env();
  assert.equal((await threadWatchApi(get(""), e)).status, 400);
  assert.equal((await threadWatchApi(new Request("http://ui.invalid/api/thread-watch", { method: "PUT" }), e)).status, 405);
});
