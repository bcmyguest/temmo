import assert from "node:assert/strict";
import { test } from "node:test";
import { phone } from "../lib/phone.ts";
import { defaultWhich } from "../lib/setup.ts";
import { ORIGIN, fixtureDoc, harness, web } from "./helpers/phone-harness.mjs";

test("--off removes the serve entry and the origin, keeping the other keys", async (t) => {
  const h = harness(t);
  h.store({ url: "http://127.0.0.1:8794", uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: true } });
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:18795" } }) });
  assert.equal(await phone(["--off"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "--https=443", "off"],
  ]);
  assert.deepEqual(h.defaults(), { url: "http://127.0.0.1:8794" });
  assert.ok(h.outText().includes("removed the stored origin"));
  assert.ok(h.outText().includes("systemctl --user restart temmo-ui"));
});

test("--off leaves a serve entry the record does not claim: no --off call, the origin still clears", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: false } });
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:18795" } }) });
  assert.equal(await phone(["--off"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [["status", "--json"], ["serve", "status", "--json"]]);
  assert.ok(h.outText().includes("not one temmo phone added; left in place"));
  assert.deepEqual(h.defaults(), {});
});

test("--off with no phone record at all leaves the 443 entry and a hand-written uiOrigin alone", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:18795" } }) });
  assert.equal(await phone(["--off"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [["status", "--json"], ["serve", "status", "--json"]]);
  assert.ok(h.outText().includes("left in place"));
  assert.ok(h.outText().includes("no origin was stored"));
  assert.deepEqual(h.defaults(), { uiOrigin: ORIGIN });
});

test("--off removes the stored origin of a reused address and leaves every serve entry alone", async (t) => {
  const h = harness(t);
  const reusedOrigin = "https://temmo-ui.example.ts.net";
  h.store({ url: "http://127.0.0.1:8794", uiOrigin: reusedOrigin, phone: { origin: reusedOrigin, serveAdded: false } });
  h.ts.set({ serve: fixtureDoc() });
  assert.equal(await phone(["--off"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [["status", "--json"], ["serve", "status", "--json"]]);
  assert.ok(h.outText().includes("an entry temmo phone did not add; left in place"));
  assert.ok(h.outText().includes("removed the stored origin"));
  assert.deepEqual(h.defaults(), { url: "http://127.0.0.1:8794" });
});

test("--off says TEMMO_UI_ORIGIN still applies when the env sets it", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: false } });
  h.ts.set({ serve: {} });
  const env = { ...h.env, TEMMO_UI_ORIGIN: "https://elsewhere.example.ts.net" };
  assert.equal(await phone(["--off"], { env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.ok(h.outText().includes("TEMMO_UI_ORIGIN is set (https://elsewhere.example.ts.net) and still applies"));
  assert.deepEqual(h.defaults(), {});
});

test("--off refuses a foreign entry and keeps the origin", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:3000" } }) });
  assert.equal(await phone(["--off"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /not temmo's/);
  assert.equal(h.defaults().uiOrigin, ORIGIN);
  assert.ok(!h.ts.calls().some((args) => args.at(-1) === "off"));
});

test("--off with no serve entry only clears the stored origin", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: false } });
  h.ts.set({ serve: {} });
  assert.equal(await phone(["--off"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [["status", "--json"], ["serve", "status", "--json"]]);
  assert.deepEqual(h.defaults(), {});
});
