// GET /api/factory-home: the project's Factory page sections, or the refusal that says why there are none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factoryHomeApi } from "../web/server/factory-home-api.ts";

const NOW = new Date(2026, 11, 30, 12, 0).getTime();
const tasks = [{ id: "a", title: "Ready one", status: "decided", blockers: [] }];
const projects = new Map([["temmo", { cfg: { project: "temmo" }, tasks: { list: () => tasks } }], ["bare", { cfg: { project: "bare" } }]]);
const deps = (overrides = {}) => ({ caller: () => null, projects, hosted: false, now: () => NOW, started: () => false, ...overrides });
const get = (query = "") => new Request("http://127.0.0.1/api/factory-home" + query);

test("the project's sections come from its task store, with no-store caching", async () => {
  const response = factoryHomeApi(get("?project=temmo"), deps());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.ready, 1);
  assert.deepEqual(body.upNext, [{ id: "a", title: "Ready one" }]);
});

test("a project with no task store gets empty sections", async () => {
  const body = await factoryHomeApi(get("?project=bare"), deps()).json();
  assert.equal(body.ready, 0);
  assert.deepEqual(body.board, []);
});

test("an unknown project is 404 and a hosted server is 403", async () => {
  const unknown = factoryHomeApi(get("?project=nope"), deps());
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error, "Unknown project");
  const hosted = factoryHomeApi(get("?project=temmo"), deps({ hosted: true }));
  assert.equal(hosted.status, 403);
});

test("a refused caller gets the status the refusal carries", async () => {
  const refused = factoryHomeApi(get("?project=temmo"), deps({ caller: () => { throw Object.assign(new Error("Sign in with GitHub"), { status: 401 }); } }));
  assert.equal(refused.status, 401);
  assert.equal((await refused.json()).error, "Sign in with GitHub");
});

test("the body says whether the operator has ever started the factory", async () => {
  const body = await (await factoryHomeApi(get("?project=temmo"), deps({ started: () => true }))).json();
  assert.equal(body.started, true);
});
