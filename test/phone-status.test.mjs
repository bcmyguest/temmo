import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { phone } from "../lib/phone.ts";
import { defaultWhich } from "../lib/setup.ts";
import { HOST, ORIGIN, answeringOriginFetch, fixtureDoc, harness, web } from "./helpers/phone-harness.mjs";

test("--status shows the stored address, the serve state and whether the addresses answer", async (t) => {
  const h = harness(t);
  const server = createServer((req, res) => res.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  h.env.TEMMO_UI_PORT = String(port);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serve: web({ "/": { Proxy: `http://127.0.0.1:${port}` } }) });
  const urls = [];
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, fetchImpl: answeringOriginFetch(urls) }), 0);
  assert.ok(h.outText().includes(`origin: ${ORIGIN}`));
  assert.ok(h.outText().includes(`served: yes (private, tailnet only, ${HOST}:443 -> http://127.0.0.1:${port})`));
  assert.ok(h.outText().includes("funnel: off (nothing is public)"));
  assert.ok(h.outText().includes(`local UI http://127.0.0.1:${port}: answers`));
  assert.ok(h.outText().includes(`stored origin ${ORIGIN}: answers`));
  // The origin check ran against the stored origin, and nothing else.
  assert.deepEqual(urls, [ORIGIN]);
});

test("--status also shows whether funnel is on, and never calls a funnel entry private", async (t) => {
  const h = harness(t);
  const server = createServer((req, res) => res.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  h.env.TEMMO_UI_PORT = String(port);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serve: {
    Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } },
    AllowFunnel: { [`${HOST}:443`]: true },
  } });
  const urls = [];
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, fetchImpl: answeringOriginFetch(urls) }), 0);
  assert.ok(h.outText().includes(`served: yes (public (funnel), ${HOST}:443 -> http://127.0.0.1:${port})`));
  assert.ok(h.outText().includes(`funnel: on — ${HOST}:443 is public`));
  assert.ok(!h.outText().includes("tailnet only"));
  assert.deepEqual(urls, [ORIGIN]);
});

test("--status with nothing stored exits 1 and says so", async (t) => {
  const h = harness(t);
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /no origin stored yet/);
});

test("--status exits 1 when nothing listens on the port and says so", async (t) => {
  const h = harness(t);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  server.close();
  h.env.TEMMO_UI_PORT = String(port);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serve: {} });
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.ok(h.outText().includes("does not answer"));
  assert.ok(h.outText().includes("served: no"));
  assert.ok(h.outText().includes(`stored origin ${ORIGIN}: not served`));
});

test("--status says served: yes for a reused address, and exits 1 when it does not answer", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: "https://temmo-ui.example.ts.net" });
  h.ts.set({ serve: fixtureDoc() });
  // A refusal that is not a lookup failure: the reused entry still counts as served, but the origin does not
  // answer, so the exit is 1.
  const refusing = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, fetchImpl: refusing }), 1);
  assert.ok(h.outText().includes(`served: yes (private, tailnet only, temmo-ui.example.ts.net:443 -> http://127.0.0.1:18795)`));
  assert.ok(h.outText().includes("stored origin https://temmo-ui.example.ts.net: does not answer"));
});

// A live local UI, so a --status exit of 0 can only come from the served entry and the origin check.
async function localUi(t, h) {
  const server = createServer((req, res) => res.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  h.env.TEMMO_UI_PORT = String(port);
  return port;
}

// A fetch that fails the way a name lookup does: undici wraps ENOTFOUND/EAI_AGAIN into error.cause.code.
const lookupFailed = (code) => async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code } }); };

test("--status: a Service this machine cannot look up cannot be checked, and does not fail the exit", async (t) => {
  // tailscale shows a Service's name only to devices the policy lets reach it; the hosting machine often is not
  // one. ENOTFOUND and EAI_AGAIN both mean this machine has no access — the address may still work from the phone.
  for (const code of ["ENOTFOUND", "EAI_AGAIN"]) {
    const h = harness(t);
    const port = await localUi(t, h);
    h.store({ uiOrigin: "https://temmo-ui.example.ts.net" });
    h.ts.set({ serve: { Services: { "svc:temmo-ui": { Web: { "temmo-ui.example.ts.net:443": { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } } } } });
    assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, fetchImpl: lookupFailed(code) }), 0);
    assert.ok(h.outText().includes("stored origin https://temmo-ui.example.ts.net: cannot be checked from this machine, which has no access to that Service; open it on the phone"));
  }
});

test("--status: this machine's own name that cannot be looked up is still a failure", async (t) => {
  const h = harness(t);
  const port = await localUi(t, h);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serve: web({ "/": { Proxy: `http://127.0.0.1:${port}` } }) });
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, fetchImpl: lookupFailed("EAI_AGAIN") }), 1);
  assert.ok(h.outText().includes(`stored origin ${ORIGIN}: does not answer`));
});

test("--status: a Service the machine can reach but that does not answer is still a failure", async (t) => {
  const h = harness(t);
  const port = await localUi(t, h);
  h.store({ uiOrigin: "https://temmo-ui.example.ts.net" });
  h.ts.set({ serve: { Services: { "svc:temmo-ui": { Web: { "temmo-ui.example.ts.net:443": { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } } } } });
  const refusing = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich, fetchImpl: refusing }), 1);
  assert.ok(h.outText().includes("stored origin https://temmo-ui.example.ts.net: does not answer"));
});

test("--status exits 1 when tailscale cannot say the serve state", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN });
  h.ts.set({ serveStatusFail: "serve status: boom" });
  assert.equal(await phone(["--status"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.ok(h.outText().includes("served: unknown (serve status: boom)"));

  const h2 = harness(t);
  h2.store({ uiOrigin: ORIGIN });
  // Same trick as the not-installed test: an empty directory inside the scratch folder stands in for a
  // machine without tailscale, never the developer's real /usr/bin.
  const emptyBin = path.join(h2.home, "empty-bin");
  mkdirSync(emptyBin);
  assert.equal(await phone(["--status"], { env: { HOME: h2.home, PATH: emptyBin }, out: h2.out, err: h2.err, run: h2.run, which: defaultWhich }), 1);
  assert.ok(h2.outText().includes("served: unknown (tailscale is not installed)"));
});
