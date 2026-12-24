#!/usr/bin/env node
/**
 * Packs dist/, installs the tarball globally and its app as `temmo setup` does, and builds the web app there. npm sees a
 * registry with a broken new release of a transitive package, so an install that resolves anything itself fails.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { NPM_LOCK, installApp } from "../lib/npm-app.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const BROKEN = "@assistant-ui/core";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "temmo-package-"));
const registry = spawn(process.execPath, [path.join(root, "tools", "broken-registry.mjs"), BROKEN], { stdio: ["ignore", "pipe", "inherit"] });
const readJson = (...file) => JSON.parse(fs.readFileSync(path.join(...file), "utf8"));

/** Returns the locked packages app lacks or holds at another version; an optional one may be absent, as other platforms' builds are. */
function lockDifferences(app, packages) {
  const wrong = [];
  let same = 0;
  for (const [key, entry] of Object.entries(packages)) {
    if (!key || entry.dev) continue;
    const manifest = path.join(app, key, "package.json");
    if (!fs.existsSync(manifest)) { if (!entry.optional && !entry.devOptional) wrong.push(`${key} is missing`); continue; }
    const { version } = readJson(manifest);
    if (version === entry.version) same++;
    else wrong.push(`${key} is ${version}, locked ${entry.version}`);
  }
  return { same, wrong };
}

try {
  const [url] = await once(registry.stdout, "data");
  // CI=1: without it Next installs a missing TypeScript itself, which hides a gap in the package's dependencies.
  const env = { ...process.env, HOME: scratch, CI: "1", npm_config_registry: String(url).trim(), npm_config_cache: path.join(scratch, "cache") };
  const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit", env });
  const [pkg, lock] = [readJson(root, "package.json"), readJson(root, "package-lock.json")];
  for (const kind of ["dependencies", "devDependencies"]) {
    if (!isDeepStrictEqual(pkg[kind], lock.packages[""][kind])) throw new Error(`package.json and package-lock.json disagree on ${kind}: run npm install`);
  }
  run("npm", ["pack", "--silent", "--pack-destination", scratch], dist);
  const tarball = fs.readdirSync(scratch).find((name) => name.endsWith(".tgz"));
  run("npm", ["install", "--global", "--prefix", path.join(scratch, "global"), "--no-audit", "--no-fund", path.join(scratch, tarball)], scratch);
  const installed = path.join(scratch, "global", "lib", "node_modules", "@temmo", "cli");
  if (fs.existsSync(path.join(installed, "node_modules"))) throw new Error(`${tarball} makes npm resolve dependencies itself`);
  if (!fs.readFileSync(path.join(installed, NPM_LOCK)).equals(fs.readFileSync(path.join(root, "package-lock.json")))) throw new Error(`${tarball} does not carry package-lock.json`);
  run(path.join(scratch, "global", "bin", "temmo"), ["--help"], scratch);

  // The same dependencies as ranges must fail here, or the broken release proves nothing.
  const ranges = path.join(scratch, "ranges");
  fs.mkdirSync(ranges);
  fs.writeFileSync(path.join(ranges, "package.json"), JSON.stringify({ dependencies: pkg.dependencies }));
  const control = spawnSync("npm", ["install", "--package-lock-only", "--no-audit", "--no-fund"], { cwd: ranges, env, encoding: "utf8" });
  if (control.status === 0 || !control.stderr.includes("ETARGET")) throw new Error(`the broken ${BROKEN} did not break a ranged install: ${control.stderr}`);

  const app = path.join(scratch, "app");
  const failed = installApp(installed, app, (cmd, args, { cwd }) => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr || String(r.error?.message ?? "") };
  });
  if (failed) throw new Error(failed);
  const { same, wrong } = lockDifferences(app, lock.packages);
  if (wrong.length) throw new Error(`the installed app differs from package-lock.json:\n${wrong.join("\n")}`);
  console.log(`package: ${same} installed packages match package-lock.json; a broken ${BROKEN} stops a ranged install, not this one`);
  run(process.execPath, ["deploy/build-ui.mjs"], app);
  console.log(`package: ${tarball} installs and builds its web app`);
} finally {
  registry.kill();
  fs.rmSync(scratch, { recursive: true, force: true });
}
