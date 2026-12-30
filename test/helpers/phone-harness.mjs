// What the phone test files share: the scratch harness and the constants and fixtures their answers and
// assertions are built from. Moved out of test/phone.test.mjs unchanged when the file-size cap split it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fakeTailscale } from "./fake-tailscale.mjs";
import { tempDir } from "./tmp.mjs";

export const ORIGIN = "https://phone-host.tailnet.ts.net";
export const HOST = "phone-host.tailnet.ts.net";
// One Web entry of a real serve document: "host:port" keyed, Handlers keyed by path (tailscale 1.106.6).
export const web = (handlers, hostPort = `${HOST}:443`) => ({ Web: { [hostPort]: { Handlers: handlers } } });

// The reviewer's main fixture against the harness machine: other apps on host:443 and host:8443, a photos
// Service, and svc:temmo-ui serving the UI port under its own host name.
export const fixtureDoc = (drop = {}) => ({
  TCP: { "443": { HTTPS: true }, "8443": { HTTPS: true } },
  Web: {
    ...(drop.noMachine443 ? {} : { [`${HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:2283" } } } }),
    [`${HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8080" } } },
  },
  Services: {
    "svc:photos": { TCP: { "443": { HTTPS: true } }, Web: { "photos.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:2283" } } } } },
    ...(drop.noServiceUi ? {} : { "svc:temmo-ui": { TCP: { "443": { HTTPS: true } }, Web: { "temmo-ui.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:18795" } } } } } }),
  },
});

// An origin fetch that answers and records every URL it was called with: the --status origin check goes in
// through fetchImpl, so no real address, certificate or TLS setting is involved.
export function answeringOriginFetch(urls) {
  return async (url) => { urls.push(String(url)); return new Response("ok"); };
}

// A scratch HOME, a fake tailscale on PATH, and captured stdio. run spawns the fake with the scratch env and
// checks r.error before the caller asserts (the test-spawn-check-error rule). The env's PATH holds nothing but
// the fake's binDir — a test must never reach a real tailscale (or any program on the developer's PATH) by
// mistake, so run refuses any cmd that is not a program inside this test's scratch folder. The fake starts
// through an absolute node path (its shebang), so it needs no /usr/bin.
export function harness(t) {
  const home = tempDir(t, "temmo-phone-");
  const ts = fakeTailscale(home);
  const outLines = [];
  const errLines = [];
  const env = { HOME: home, PATH: ts.binDir, TEMMO_UI_PORT: "18795" };
  const inScratch = (full) => {
    const resolved = path.resolve(full);
    return resolved === home || resolved.startsWith(home + path.sep);
  };
  const run = (cmd, args) => {
    const candidates = path.isAbsolute(cmd) ? [cmd] : env.PATH.split(path.delimiter).map((dir) => path.join(dir, cmd));
    if (!candidates.some((full) => inScratch(full) && existsSync(full))) {
      throw new Error(`temmo phone test: refusing to run ${cmd}; only programs inside the scratch folder ${home} may run`);
    }
    const r = spawnSync(candidates[0], args, { encoding: "utf8", env });
    if (r.error) throw r.error;
    return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
  };
  const defaultsFile = path.join(home, ".config", "temmo", "defaults.json");
  return {
    home, ts, env, run, defaultsFile,
    out: { write: (s) => { outLines.push(s); } },
    err: { write: (s) => { errLines.push(s); } },
    outText: () => outLines.join(""),
    errText: () => errLines.join(""),
    defaults: () => JSON.parse(readFileSync(defaultsFile, "utf8")),
    store: (value) => {
      mkdirSync(path.dirname(defaultsFile), { recursive: true });
      writeFileSync(defaultsFile, JSON.stringify(value));
    },
  };
}
