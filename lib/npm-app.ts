/**
 * The app `temmo setup` installs from the published npm package, with exactly the dependencies package-lock.json holds.
 * npm resolves the dependencies of a global or npx install itself and reads no lock there, so the published package names
 * none and ships the lock as NPM_LOCK (tools/build-package.mjs); `npm ci` then installs the locked tree beside it.
 */
import fs from "node:fs";
import path from "node:path";
import { readJson } from "./store.ts";

type Run = (cmd: string, args: string[], opts: { cwd: string }) => { code: number; stdout: string; stderr: string };

export const NPM_LOCK = "npm-lock.json";
const SKIP_COPY = new Set(["node_modules", ".git", path.join("web", ".next"), path.join("web", ".next-demo"), path.join("web", ".next-builds"), "site"]);

const readText = (file: string): string => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };

/** Where setup installs the app; npm may delete the npx cache, and plugins and services need a stable path. */
export const appDir = (home: string): string => path.join(home, ".local", "share", "temmo", "app");

/** The installed app's CLI when root is the published package, which has no dependencies to run every command; else "". */
export function appCli(root: string, home: string): string {
  const cli = path.join(appDir(home), "scripts", "temmo.mjs");
  return fs.existsSync(path.join(root, NPM_LOCK)) && fs.existsSync(cli) ? cli : "";
}

/** Whether app already holds the package at root with its locked dependencies; npm writes .package-lock.json last. */
export function appCurrent(root: string, app: string): boolean {
  const lock = readText(path.join(root, NPM_LOCK));
  const version = (dir: string) => readJson<{ version?: string }>(path.join(dir, "package.json"))?.version;
  return lock !== "" && lock === readText(path.join(app, "package-lock.json")) && version(root) === version(app)
    && fs.existsSync(path.join(app, "node_modules", ".package-lock.json"));
}

/**
 * Copies the package at root to app and installs its dependencies there. The copy is completed beside app and then
 * swapped in, so a failed or interrupted install leaves app as it was. Returns why it failed, or "".
 */
export function installApp(root: string, app: string, run: Run): string {
  const dest = `${app}.new`;
  const old = `${app}.old`;
  // A setup that died between the two renames below left only the old copy.
  if (!fs.existsSync(app) && fs.existsSync(old)) fs.renameSync(old, app);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(root, dest, { recursive: true, filter: (from) => !SKIP_COPY.has(path.relative(root, from)) });
  const lock = readJson<{ packages: Record<string, { dependencies?: object }> }>(path.join(dest, NPM_LOCK));
  if (lock) {
    // npm ci refuses a package.json that disagrees with the lock.
    const manifest = path.join(dest, "package.json");
    fs.writeFileSync(manifest, `${JSON.stringify({ ...readJson<object>(manifest), dependencies: lock.packages[""].dependencies }, null, 2)}\n`);
    fs.renameSync(path.join(dest, NPM_LOCK), path.join(dest, "package-lock.json"));
  }
  const verb = fs.existsSync(path.join(dest, "package-lock.json")) ? "ci" : "install";
  const npm = run("npm", [verb, "--omit=dev", "--no-audit", "--no-fund"], { cwd: dest });
  if (npm.code !== 0) return `npm ${verb} failed: ${(npm.stderr || npm.stdout).trim().split("\n").slice(-3).join(" ")}`;
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(app)) fs.renameSync(app, old);
  fs.renameSync(dest, app);
  fs.rmSync(old, { recursive: true, force: true });
  return "";
}
