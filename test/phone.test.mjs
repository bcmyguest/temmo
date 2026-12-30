import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { phone } from "../lib/phone.ts";
import { defaultWhich } from "../lib/setup.ts";
import { HOST, ORIGIN, fixtureDoc, harness, web } from "./helpers/phone-harness.mjs";

test("--yes serves the UI port, stores the origin, and prints the address and the restart command", async (t) => {
  const h = harness(t);
  h.ts.set({ dnsName: "Phone-Host.Tailnet.TS.NET.", serve: {} });
  const io = { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich };
  assert.equal(await phone(["--yes"], io), 0);
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "--bg", "--https=443", "http://127.0.0.1:18795"],
  ]);
  assert.deepEqual(h.defaults(), { uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: true } });
  assert.equal(statSync(h.defaultsFile).mode & 0o777, 0o600);
  assert.ok(h.outText().includes(`Served: ${ORIGIN}`));
  assert.ok(h.outText().includes("systemctl --user restart temmo-ui"));
  assert.ok(!h.outText().toLowerCase().includes("funnel"));
});

test("stores the origin beside the keys setup already wrote, at mode 0600", async (t) => {
  const h = harness(t);
  h.store({ url: "http://127.0.0.1:8794", peers: "claude" });
  h.ts.set({ serve: {} });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.defaults(), { url: "http://127.0.0.1:8794", peers: "claude", uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: true } });
});
test("refuses before tailscale when defaults.json is not a JSON object, so no serve entry is orphaned", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  mkdirSync(path.dirname(h.defaultsFile), { recursive: true });
  writeFileSync(h.defaultsFile, "{oops not json");
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /not a JSON object; fix it by hand first/);
  assert.match(h.errText(), /nothing was changed/);
  // The refusal happens under the lock, before any serve call: there is no entry to orphan.
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
  ]);
  assert.equal(readFileSync(h.defaultsFile, "utf8"), "{oops not json");
});

// A run that corrupts defaults.json right after the serve entry goes in: the pre-check passed, so only the
// write can catch it — and this run added the entry, so it must come back down.
function corruptAfterServe(h) {
  return (cmd, args) => {
    const r = h.run(cmd, args);
    if (args[0] === "serve" && args[1] === "--bg") {
      mkdirSync(path.dirname(h.defaultsFile), { recursive: true });
      writeFileSync(h.defaultsFile, "{oops not json");
    }
    return r;
  };
}

test("when the write fails after this run added the serve entry, the entry is removed again", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {} });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: corruptAfterServe(h), which: defaultWhich }), 1);
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "--bg", "--https=443", "http://127.0.0.1:18795"],
    ["serve", "--https=443", "off"],
  ]);
  assert.match(h.errText(), /not a JSON object/);
  assert.ok(h.errText().includes("Removed the serve entry this run added"));
  assert.equal(readFileSync(h.defaultsFile, "utf8"), "{oops not json");
});

test("when the entry cannot be removed again, the command says so and names the manual command", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {}, offFail: "serve off: boom" });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: corruptAfterServe(h), which: defaultWhich }), 1);
  assert.ok(h.errText().includes("Could not remove the serve entry this run added (serve off: boom)"));
  assert.ok(h.errText().includes("tailscale serve --https=443 off"));
  assert.equal(existsSync(h.defaultsFile), true);
});

test("backs the old defaults.json up before storing over it, and keeps the mode 0600", async (t) => {
  const h = harness(t);
  h.store({ url: "http://127.0.0.1:8794" });
  h.ts.set({ serve: {} });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  const dir = path.dirname(h.defaultsFile);
  const backups = readdirSync(dir).filter((name) => name.startsWith("defaults.json.bak-"));
  assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, backups[0]), "utf8")), { url: "http://127.0.0.1:8794" });
  assert.equal(h.defaults().url, "http://127.0.0.1:8794");
  assert.equal(h.defaults().uiOrigin, ORIGIN);
  assert.equal(statSync(h.defaultsFile).mode & 0o777, 0o600);
});

test("keeps a serve entry temmo already added and stores the origin again", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:18795" } }) });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.ok(!h.ts.calls().some((args) => args[0] === "serve" && args[1] !== "status"));
  assert.equal(h.defaults().uiOrigin, ORIGIN);
  assert.ok(h.outText().includes("Already serving"));
});

test("a second run whose entry hangs in both Web and Services adds nothing and says Already serving", async (t) => {
  const h = harness(t);
  const handlers = { "/": { Proxy: "http://127.0.0.1:18795" } };
  h.ts.set({ serve: {
    Web: { [`${HOST}:443`]: { Handlers: handlers } },
    Services: { "svc:temmo-ui": { Web: { "temmo-ui.example.ts.net:443": { Handlers: handlers } } } },
  } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "status", "--json"],
  ]);
  assert.equal(h.defaults().uiOrigin, ORIGIN);
  assert.ok(h.outText().includes("Already serving"));
  assert.ok(!h.outText().toLowerCase().includes("serve http://"));
});

test("a re-run over an entry temmo already added keeps the record claiming it", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: ORIGIN, phone: { origin: ORIGIN, serveAdded: true } });
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:18795" } }) });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.defaults().phone, { origin: ORIGIN, serveAdded: true });
});

test("a re-run over a reused address never claims the entry, even a record that says temmo added it", async (t) => {
  const h = harness(t);
  const reusedOrigin = "https://temmo-ui.example.ts.net";
  h.store({ uiOrigin: reusedOrigin, phone: { origin: reusedOrigin, serveAdded: true } });
  h.ts.set({ serve: fixtureDoc() });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.defaults().phone, { origin: reusedOrigin, serveAdded: false });
});

test("a re-run whose 443 entry has a different origin than the old record does not claim it", async (t) => {
  const h = harness(t);
  h.store({ uiOrigin: "https://temmo-ui.example.ts.net", phone: { origin: "https://temmo-ui.example.ts.net", serveAdded: true } });
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:18795" } }) });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.defaults().phone, { origin: ORIGIN, serveAdded: false });
});

test("refuses when tailscale is not installed, naming the exact next step", async (t) => {
  const h = harness(t);
  // PATH points at an empty directory inside the scratch folder, so the real /usr/bin/tailscale cannot be
  // found even on a machine that has Tailscale installed.
  const emptyBin = path.join(h.home, "empty-bin");
  mkdirSync(emptyBin);
  const code = await phone(["--yes"], { env: { ...h.env, PATH: emptyBin }, out: h.out, err: h.err, run: h.run, which: defaultWhich });
  assert.equal(code, 1);
  assert.match(h.errText(), /tailscale is not installed/);
  assert.match(h.errText(), /https:\/\/tailscale\.com\/download/);
  assert.equal(existsSync(h.defaultsFile), false);
  assert.deepEqual(h.ts.calls(), []);
});

test("the harness run refuses a program outside the scratch folder", async (t) => {
  const h = harness(t);
  // A bad `which` that names the real /usr/bin/tailscale must not reach it: run throws before spawning
  // anything, so a later test can never execute a real tailscale by mistake.
  await assert.rejects(
    phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: () => "/usr/bin/tailscale" }),
    /refusing to run \/usr\/bin\/tailscale/
  );
  assert.deepEqual(h.ts.calls(), []);
});

test("refuses when tailscale is not signed in, with tailscale up as the next step", async (t) => {
  const h = harness(t);
  h.ts.set({ backend: "NeedsLogin" });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /not connected \(BackendState: NeedsLogin\)/);
  assert.match(h.errText(), /tailscale up/);
  assert.equal(existsSync(h.defaultsFile), false);
});

test("refuses when the machine has no MagicDNS name", async (t) => {
  const h = harness(t);
  h.ts.set({ dnsName: "" });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /MagicDNS/);
  assert.equal(existsSync(h.defaultsFile), false);
});

test("refuses a serve entry that belongs to something else", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: web({ "/": { Proxy: "http://127.0.0.1:3000" } }) });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /not temmo's/);
  assert.match(h.errText(), /http:\/\/127\.0\.0\.1:3000/);
  assert.equal(existsSync(h.defaultsFile), false);
});

test("refuses when the temmo entry is funnel: the app is public, nothing is stored", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: { ...web({ "/": { Proxy: "http://127.0.0.1:18795" } }), AllowFunnel: { [`${HOST}:443`]: true } } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /public/);
  assert.match(h.errText(), /funnel/);
  assert.equal(existsSync(h.defaultsFile), false);
  assert.ok(!h.ts.calls().some((args) => args[0] === "serve" && args[1] !== "status"));
});

test("a foreign app's funnel entry is none of temmo's business: the command still serves", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: { ...web({ "/": { Proxy: "http://127.0.0.1:18795" } }), AllowFunnel: { "other.example.ts.net:443": true } } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.equal(h.defaults().uiOrigin, ORIGIN);
});

test("serve entries on other ports are not in the way: 8443 is someone else's, 443 is still temmo's to take", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {
    Web: { [`${HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9000" } } } },
    Services: { "svc:other": { Web: { "svc.example.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:9001" } } } } } },
    AllowFunnel: { [`${HOST}:8443`]: true },
  } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.equal(h.defaults().uiOrigin, ORIGIN);
  assert.deepEqual(h.ts.calls().at(-1), ["serve", "--bg", "--https=443", "http://127.0.0.1:18795"]);
});

test("reuses an entry of ours on another port as the origin: no second entry is added", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: { Web: { [`${HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:18795" } } } } } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.ok(!h.ts.calls().some((args) => args[0] === "serve" && args[1] !== "status"));
  assert.equal(h.defaults().uiOrigin, "https://phone-host.tailnet.ts.net:8443");
  assert.equal(h.defaults().phone.serveAdded, false);
  assert.ok(h.outText().includes("Already serving https://phone-host.tailnet.ts.net:8443"));
  assert.ok(h.outText().includes("no second entry is added"));
});

test("the fixture: the Service entry is reused as the origin even though the machine's own 443 is another app's", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: fixtureDoc() });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.deepEqual(h.ts.calls(), [
    ["status", "--json"],
    ["serve", "status", "--json"],
    ["serve", "status", "--json"],
  ]);
  assert.equal(h.defaults().uiOrigin, "https://temmo-ui.example.ts.net");
  assert.equal(h.defaults().phone.serveAdded, false);
  assert.ok(h.outText().includes("Already serving https://temmo-ui.example.ts.net"));
  assert.equal(h.errText(), "");
});

test("the fixture without the Service entry refuses, naming only the machine's own 443", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: fixtureDoc({ noServiceUi: true }) });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), new RegExp(`${HOST.replace(/\./g, "\\.")}:443 / -> http://127\\.0\\.0\\.1:2283 is a serve entry that is not temmo's`));
  // 8443, the photos Service and the machine's other apps are never named.
  assert.ok(!h.errText().includes(":8443"));
  assert.ok(!h.errText().includes("svc:"));
  assert.ok(!h.errText().includes("photos"));
  assert.equal(existsSync(h.defaultsFile), false);
});

test("the fixture without the Service entry and without the machine's 443 serves", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: fixtureDoc({ noServiceUi: true, noMachine443: true }) });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 0);
  assert.equal(h.defaults().uiOrigin, ORIGIN);
  assert.equal(h.defaults().phone.serveAdded, true);
  assert.deepEqual(h.ts.calls().at(-1), ["serve", "--bg", "--https=443", "http://127.0.0.1:18795"]);
});

test("a UI entry in AllowFunnel on 8443 refuses: the app would be public, nothing is stored", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {
    ...web({ "/": { Proxy: "http://127.0.0.1:18795" } }, `${HOST}:8443`),
    AllowFunnel: { [`${HOST}:8443`]: true },
  } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /public/);
  assert.match(h.errText(), new RegExp(`${HOST.replace(/\./g, "\\.")}:8443`));
  assert.equal(existsSync(h.defaultsFile), false);
  assert.ok(!h.ts.calls().some((args) => args[0] === "serve" && args[1] !== "status"));
});

test("refuses a text handler or a TCP forward on 443, naming what is there", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: { Web: { [`${HOST}:443`]: { Handlers: { "/": { Text: "hello" } } } } } });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /serves text, not the temmo UI/);
  assert.equal(existsSync(h.defaultsFile), false);

  const h2 = harness(t);
  h2.ts.set({ serve: { TCP: { "443": { TCPForward: "tcp://127.0.0.1:22" } } } });
  assert.equal(await phone(["--yes"], { env: h2.env, out: h2.out, err: h2.err, run: h2.run, which: defaultWhich }), 1);
  assert.match(h2.errText(), /forwards TCP/);
  assert.equal(existsSync(h2.defaultsFile), false);
});

test("a failing tailscale serve leaves nothing stored", async (t) => {
  const h = harness(t);
  h.ts.set({ serve: {}, serveFail: "serve: not signed in" });
  assert.equal(await phone(["--yes"], { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich }), 1);
  assert.match(h.errText(), /tailscale serve failed/);
  assert.equal(existsSync(h.defaultsFile), false);
});

test("an unknown option, or --status with --off, is a usage error", async (t) => {
  const h = harness(t);
  const io = { env: h.env, out: h.out, err: h.err, run: h.run, which: defaultWhich };
  assert.equal(await phone(["--nope"], io), 2);
  assert.match(h.errText(), /unknown option --nope/);
  assert.equal(await phone(["--status", "--off"], io), 2);
  assert.match(h.errText(), /choose one of --status or --off/);
});
