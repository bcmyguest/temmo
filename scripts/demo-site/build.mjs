#!/usr/bin/env node
/**
 * Writes the static demo of the Temmo phone UI into <out-dir>, served at /temmo/demo/.
 * It records the production UI (npm run build first) on an invented workspace through a proxy, then copies the built assets
 * and the recording beside shim.js, which answers the app's API from the recording with no server. Needs Chromium:
 * CHROME_PATH, or the Playwright browser when unset. Usage: node scripts/demo-site/build.mjs <out-dir>
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { site } from "../../site/src/site.config.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HERE = fileURLToPath(new URL(".", import.meta.url));
const WEB = join(ROOT, "web");
const PREFIX = "/temmo/demo";
const TEXT = /\.(html|js|css|json|svg|txt|webmanifest)$/;
// Reserved example domains (RFC 2606) are placeholders in the app's own text, not contact details.
const EMAIL = /[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const BEARER = /Bearer [A-Za-z0-9._~+/-]{16,}/;

const out = process.argv[2] && resolve(process.argv[2]);
if (!out) throw new Error("usage: node scripts/demo-site/build.mjs <out-dir>");

// Resolved before HOME moves: Playwright finds its browser under the real home.
const chrome = process.env.CHROME_PATH || chromium.executablePath();
if (!existsSync(chrome)) throw new Error(`no Chromium at ${chrome}: run npx playwright-core install chromium, or set CHROME_PATH`);

// Before any temmo module loads: a scratch HOME and no TEMMO_* setting from the caller's shell (record.mjs does the same).
const scratch = mkdtempSync(join(tmpdir(), "temmo-demo-build-"));
const home = join(scratch, "home");
mkdirSync(home, { recursive: true });
for (const key of Object.keys(process.env)) if (/^(TEMMO_|AI_COLLAB_|CODEX_|CLAUDE)/.test(key)) delete process.env[key];
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, ".config");
process.env.XDG_DATA_HOME = join(home, ".local/share");
process.env.XDG_STATE_HOME = join(home, ".local/state");
process.env.XDG_CACHE_HOME = join(home, ".cache");

try {
  const { productionDistDir } = await import(join(ROOT, "lib/ui-build-output.ts"));
  const dist = join(WEB, productionDistDir(WEB));
  if (!existsSync(join(dist, "BUILD_ID"))) throw new Error(`no production build at ${dist}: run npm run build first`);
  const { demoFixture } = await import("./fixture.mjs");
  const { capture } = await import("./capture.mjs");

  const fixture = await demoFixture(scratch);
  let recording;
  try {
    recording = await capture(fixture.url, { ...fixture, executablePath: chrome });
  } finally {
    await fixture.close();
  }
  // The scratch path is the only machine path the recording holds; it becomes /work.
  const scrub = text => text.split(scratch).join("/work");
  // Root paths the app names in its own code (the icon, the worker) get the prefix wherever a quote or backtick opens them.
  const roots = Object.keys(recording.statics).filter(path => path !== "/");
  const rewrite = text => {
    let next = text.replaceAll("/_next/", PREFIX + "/_next/");
    for (const path of roots) next = next.replaceAll(`"${path}`, `"${PREFIX}${path}`).replaceAll(`\`${path}`, `\`${PREFIX}${path}`);
    return next.replace(/(href|src)="\/(?!\/|temmo\/demo\/)/g, `$1="${PREFIX}/`);
  };

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(dist, "static"), join(out, "_next/static"), { recursive: true });
  for (const [path, file] of Object.entries(recording.statics)) {
    const target = join(out, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, rewrite(scrub(file.body)));
  }
  const html = scrub(recording.html);
  if (!/<head[^>]*>/.test(html)) throw new Error("recorded page has no <head>");
  const head = `<meta name="robots" content="noindex"><meta name="description" content="${site.description}"><meta property="og:title" content="${site.name}: ${site.tagline}"><meta property="og:description" content="${site.description}"><script src="${PREFIX}/demo-data.js"></script><script src="${PREFIX}/shim.js"></script>`;
  writeFileSync(join(out, "index.html"), rewrite(html).replace(/<head([^>]*)>/, `<head$1>${head}`));
  const data = { recordedAt: recording.recordedAt, sessions: fixture.sessions, entries: {} };
  for (const [key, entry] of Object.entries(recording.entries)) {
    data.entries[key] = entry.stream ? { stream: true, frames: scrub(entry.frames) } : { ...entry, body: scrub(entry.body) };
  }
  writeFileSync(join(out, "demo-data.js"), "window.__TEMMO_DEMO__ = " + JSON.stringify(data) + ";\n");
  cpSync(join(HERE, "shim.js"), join(out, "shim.js"));
  for (const file of listFiles(out).filter(item => /\.(js|css)$/.test(item))) {
    const text = readFileSync(file, "utf8");
    const next = rewrite(text);
    if (next !== text) writeFileSync(file, next);
  }
  scan(out, scratch);
  const files = listFiles(out);
  const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
  console.log(`demo: ${files.length} files, ${(bytes / 1024).toFixed(0)} KiB, ${Object.keys(data.entries).length} recorded answers -> ${out}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

// Fails the build on anything from this machine or a real account; the names are checked only when long enough to mean something.
function scan(dir, scratch) {
  const user = userInfo().username;
  const host = hostname();
  const banned = [["/home/", "a home path"], ["ts.net", "a tailnet name"], ["/tmp/temmo-demo-build-", "the scratch dir"], [scratch, "the scratch dir"]];
  // GitHub's shared runner account is not a person, and its name is an ordinary word in the app.
  const shared = process.env.GITHUB_ACTIONS === "true" && user === "runner";
  if (user.length >= 3 && !shared) banned.push([user, "the OS user name"]);
  if (host.length >= 3) banned.push([host, "the hostname"]);
  for (const file of listFiles(dir).filter(item => TEXT.test(item))) {
    const text = readFileSync(file, "utf8");
    for (const [needle, what] of banned) if (text.includes(needle)) throw new Error(`${file} holds ${what}`);
    const bearer = text.match(BEARER);
    if (bearer) throw new Error(`${file} holds a bearer token`);
    const email = text.match(EMAIL);
    if (email) throw new Error(`${file} holds an email-like string: ${email[0]}`);
  }
}
