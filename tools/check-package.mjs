#!/usr/bin/env node
/** Packs dist/, installs the tarball in an empty folder as `temmo setup` does, and builds the web app there. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { pinDependencies } from "./build-package.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const read = (...file) => JSON.parse(fs.readFileSync(path.join(...file), "utf8"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "temmo-package-"));
// CI=1: without it Next installs a missing TypeScript itself, which hides a gap in the package's dependencies.
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, HOME: scratch, CI: "1" } });

try {
  run("npm", ["pack", "--silent", "--pack-destination", scratch], dist);
  const tarball = fs.readdirSync(scratch).find((name) => name.endsWith(".tgz"));
  run("tar", ["-xzf", tarball], scratch);
  const app = path.join(scratch, "package");
  const [pkg, lock] = [read(root, "package.json"), read(root, "package-lock.json")];
  for (const kind of ["dependencies", "devDependencies"]) {
    if (!isDeepStrictEqual(pkg[kind], lock.packages[""][kind])) throw new Error(`package.json and package-lock.json disagree on ${kind}: run npm install`);
  }
  if (!isDeepStrictEqual(read(app, "package.json").dependencies, pinDependencies(pkg, lock).dependencies)) throw new Error(`${tarball} does not pin the dependency versions of package-lock.json`);
  run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], app);
  for (const name of Object.keys(pkg.dependencies)) {
    const [got, want] = [read(app, "node_modules", name, "package.json").version, lock.packages[`node_modules/${name}`].version];
    if (got !== want) throw new Error(`${tarball} installs ${name} ${got}, package-lock.json has ${want}`);
  }
  run(process.execPath, ["scripts/temmo.mjs", "--help"], app);
  run(process.execPath, ["deploy/build-ui.mjs"], app);
  console.log(`package: ${tarball} installs and builds its web app`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
