import assert from "node:assert/strict";
import { test } from "node:test";
import { planServe, originFromKey, funnelKeys, tailnetOrigin, tailnetHost, TS_STATUS_ARGV, TS_SERVE_STATUS_ARGV, tsServeArgv, tsServeOffArgv } from "../lib/phone-serve.ts";

// The reviewer's main fixture: a real serve document with the names replaced. The machine is host.example.ts.net;
// svc:temmo-ui serves the UI port under its own host name; svc:photos and the top-level 443/8443 entries are
// other apps. A Service has its own host name, so its port 443 is a different address from this machine's.
const HOST = "host.example.ts.net";
const UI = "http://127.0.0.1:8795";
const fixture = (drop = {}) => ({
  TCP: { "443": { HTTPS: true }, "8443": { HTTPS: true } },
  Web: {
    ...(drop.noMachine443 ? {} : { [`${HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:2283" } } } }),
    [`${HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8080" } } },
  },
  Services: {
    "svc:photos": { TCP: { "443": { HTTPS: true } }, Web: { "photos.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:2283" } } } } },
    ...(drop.noServiceUi ? {} : { "svc:temmo-ui": { TCP: { "443": { HTTPS: true } }, Web: { "temmo-ui.example.ts.net:443": { Handlers: { "/": { Proxy: UI } } } } } }),
  },
});
const doc = (web, services = {}) => ({ Web: web, Services: services });
const entry = (handlers, hostPort = `${HOST}:443`) => ({ [hostPort]: { Handlers: handlers } });

test("the fixture reuses the Service entry: its own host name is the origin, and no blocker names another app", () => {
  const plan = planServe(fixture(), 8795, HOST);
  assert.equal(plan.ours, false);
  assert.equal(plan.entry?.hostPort, "temmo-ui.example.ts.net:443");
  assert.equal(plan.reused?.hostPort, "temmo-ui.example.ts.net:443");
  assert.equal(originFromKey(plan.entry.hostPort), "https://temmo-ui.example.ts.net");
  assert.equal(plan.uiEntries.length, 1);
  assert.deepEqual(plan.publicEntries, []);
  assert.deepEqual(plan.blockers, []);
});

test("rule 1: every / proxy to the UI port is found, in Web and in each Service, on any port", () => {
  const document = {
    Web: {
      [`${HOST}:8443`]: { Handlers: { "/": { Proxy: UI } } },
      [`${HOST}:9443`]: { Handlers: { "/": { Text: "not a proxy" } } },
    },
    Services: {
      "svc:a": { Web: { "a.example.ts.net:443": { Handlers: { "/": { Proxy: `${UI}/` } } } } },
      "svc:b": { Web: { "b.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } },
    },
  };
  const plan = planServe(document, 8795, HOST);
  assert.deepEqual(plan.uiEntries.map((e) => e.hostPort), [`${HOST}:8443`, "a.example.ts.net:443"]);
  assert.equal(plan.reused?.hostPort, `${HOST}:8443`);
  assert.deepEqual(plan.blockers, []);
});

test("the machine's own <host>:443 entry is ours when it is exactly the UI proxy; a Service entry never is", () => {
  const plan = planServe(doc(entry({ "/": { Proxy: UI } })), 8795, HOST);
  assert.equal(plan.ours, true);
  assert.equal(plan.entry?.hostPort, `${HOST}:443`);
  assert.equal(plan.reused, null);
  assert.deepEqual(plan.blockers, []);

  const viaService = planServe(doc({}, { "svc:temmo-ui": { Web: entry({ "/": { Proxy: UI } }, "temmo-ui.example.ts.net:443") } }), 8795, HOST);
  assert.equal(viaService.ours, false);
  assert.equal(viaService.reused?.hostPort, "temmo-ui.example.ts.net:443");
});

test("planServe treats an empty document, null and junk as nothing served", () => {
  for (const document of [{}, null, { Web: null }, "nonsense", []]) {
    const plan = planServe(document, 8795, HOST);
    assert.equal(plan.ours, false);
    assert.equal(plan.entry, null);
    assert.deepEqual(plan.uiEntries, []);
    assert.deepEqual(plan.blockers, []);
  }
});

test("rule 4: with the UI served nowhere, only the machine's own 443 is named — not 8443, not a Service", () => {
  const plan = planServe(fixture({ noServiceUi: true }), 8795, HOST);
  assert.equal(plan.entry, null);
  assert.deepEqual(plan.blockers, [`${HOST}:443 / -> http://127.0.0.1:2283 is a serve entry that is not temmo's`]);
});

test("rule 4: the fixture without the Service entry and without the machine's 443 serves", () => {
  const plan = planServe(fixture({ noServiceUi: true, noMachine443: true }), 8795, HOST);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.entry, null);
  assert.equal(plan.ours, false);
});

test("rule 2: a UI entry in AllowFunnel on any port makes the app public — a blocker, and nothing to store", () => {
  const on8443 = planServe({ ...doc(entry({ "/": { Proxy: UI } }, `${HOST}:8443`)), AllowFunnel: { [`${HOST}:8443`]: true } }, 8795, HOST);
  assert.equal(on8443.publicEntries.length, 1);
  assert.equal(on8443.blockers.length, 1);
  assert.match(on8443.blockers[0], /public/);
  assert.match(on8443.blockers[0], /funnel/);
  assert.match(on8443.blockers[0], /host\.example\.ts\.net:8443/);
  // The entry is still reported, so --status can name it; the caller refuses on the blocker.
  assert.equal(on8443.entry?.hostPort, `${HOST}:8443`);

  const publicFixture = { ...fixture(), AllowFunnel: { "temmo-ui.example.ts.net:443": true } };
  const viaService = planServe(publicFixture, 8795, HOST);
  assert.equal(viaService.publicEntries.length, 1);
  assert.match(viaService.blockers[0], /temmo-ui\.example\.ts\.net:443/);
});

test("rule 4: text, a file and a TCP forward on the machine's own 443 are refused; a second path is not in the way", () => {
  const text = planServe(doc(entry({ "/": { Text: "hello" } })), 8795, HOST);
  assert.match(text.blockers[0], /serves text, not the temmo UI/);

  const file = planServe(doc(entry({ "/": { Path: "/var/www" } })), 8795, HOST);
  assert.match(file.blockers[0], /serves the file \/var\/www, not the temmo UI/);

  // The UI is served, so rule 4 never looks: the extra path on the same entry is not in the way.
  const second = planServe(doc(entry({ "/": { Proxy: UI }, "/other": { Proxy: "http://127.0.0.1:3000" } })), 8795, HOST);
  assert.deepEqual(second.blockers, []);
  assert.equal(second.ours, true);

  const forward = planServe({ TCP: { "443": { TCPForward: "tcp://127.0.0.1:22" } } }, 8795, HOST);
  assert.match(forward.blockers[0], /port 443 forwards TCP to tcp:\/\/127\.0\.0\.1:22, not the temmo UI/);

  // HTTPS on 443 is serve itself, not a forward: nothing to refuse.
  assert.deepEqual(planServe({ TCP: { "443": { HTTPS: true } } }, 8795, HOST).blockers, []);
});

test("rule 4: a Service is never in the way — its Web entries and its TCP 443 forward are not named", () => {
  const svc = planServe({
    Services: { "svc:x": { TCP: { "443": { TCPForward: "tcp://127.0.0.1:22" } }, Web: entry({ "/": { Text: "hello" } }, "svc.example.ts.net:443") } },
  }, 8795, HOST);
  assert.deepEqual(svc.blockers, []);
  assert.equal(svc.entry, null);
});

test("a foreign app's funnel entry is none of temmo's business", () => {
  const plan = planServe({ ...doc(entry({ "/": { Proxy: UI } })), AllowFunnel: { "other.example.ts.net:443": true } }, 8795, HOST);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.ours, true);
});

test("planServe takes a trailing slash on the proxy as the same target", () => {
  const plan = planServe(doc(entry({ "/": { Proxy: `${UI}/` } })), 8795, HOST);
  assert.equal(plan.ours, true);
  assert.deepEqual(plan.blockers, []);
});

test("planServe reuses an entry that already proxies the UI on another port, in Web or in a Service", () => {
  const plan = planServe(doc({
    ...entry({ "/": { Proxy: "http://127.0.0.1:9000" } }, `${HOST}:8443`),
    ...entry({ "/": { Proxy: `${UI}/` } }, `${HOST}:9443`),
  }), 8795, HOST);
  assert.equal(plan.ours, false);
  assert.equal(plan.reused?.hostPort, `${HOST}:9443`);
  assert.equal(originFromKey(plan.reused.hostPort), `https://${HOST}:9443`);
  assert.deepEqual(plan.blockers, []);

  const viaService = planServe(doc({}, { "svc:temmo-ui": { Web: entry({ "/": { Proxy: UI } }, "temmo-ui.example.ts.net:8443") } }), 8795, HOST);
  assert.equal(viaService.reused?.hostPort, "temmo-ui.example.ts.net:8443");

  // An entry on the machine's own 443 is the plan's own, never a reuse.
  const on443 = planServe(doc(entry({ "/": { Proxy: UI } })), 8795, HOST);
  assert.equal(on443.reused, null);
});

test("originFromKey reads the host and port of a Web key, leaving :443 out", () => {
  assert.equal(originFromKey(`${HOST}:443`), `https://${HOST}`);
  assert.equal(originFromKey(`${HOST}:8443`), `https://${HOST}:8443`);
  assert.equal(originFromKey("temmo-ui.example.ts.net:9443"), "https://temmo-ui.example.ts.net:9443");
  assert.equal(originFromKey("Other.TS.NET:443"), "https://other.ts.net");
});

test("funnelKeys lists every AllowFunnel key turned on, on any port", () => {
  assert.deepEqual(funnelKeys({ AllowFunnel: { [`${HOST}:443`]: true, [`${HOST}:8443`]: true, "other.ts.net:443": false } }), [`${HOST}:443`, `${HOST}:8443`]);
  assert.deepEqual(funnelKeys({}), []);
  assert.deepEqual(funnelKeys({ AllowFunnel: "no" }), []);
});

test("tailnetHost and tailnetOrigin read only Self.DNSName, lowercased and without the trailing dot", () => {
  assert.equal(tailnetHost({ Self: { DNSName: "Host.Tailnet.TS.NET." } }), "host.tailnet.ts.net");
  assert.equal(tailnetOrigin({ Self: { DNSName: "Host.Tailnet.TS.NET." } }), "https://host.tailnet.ts.net");
  assert.equal(tailnetHost({}), "");
  assert.equal(tailnetOrigin({}), "");
  assert.equal(tailnetOrigin({ Self: { DNSName: "" } }), "");
  assert.equal(tailnetOrigin(null), "");
  // The old format is gone: no Self.DnsName and no top-level DNSName anywhere.
  assert.equal(tailnetOrigin({ Self: { DnsName: "host.tailnet.ts.net." } }), "");
  assert.equal(tailnetOrigin({ DNSName: "host.tailnet.ts.net." }), "");
});

test("the argv never enables funnel, and off targets the same serve config", () => {
  assert.deepEqual(TS_STATUS_ARGV, ["status", "--json"]);
  assert.deepEqual(TS_SERVE_STATUS_ARGV, ["serve", "status", "--json"]);
  assert.deepEqual(tsServeArgv("http://127.0.0.1:8795"), ["serve", "--bg", "--https=443", "http://127.0.0.1:8795"]);
  assert.deepEqual(tsServeOffArgv(), ["serve", "--https=443", "off"]);
  const every = [TS_STATUS_ARGV, TS_SERVE_STATUS_ARGV, tsServeArgv("x"), tsServeOffArgv()].flat();
  assert.ok(!every.some((arg) => arg.toLowerCase().includes("funnel")));
});
