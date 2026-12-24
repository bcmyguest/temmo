#!/usr/bin/env node
/** Packs dist/, installs the tarball in an empty folder as `temmo setup` does, and builds the web app there. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "temmo-package-"));
// CI=1: without it Next installs a missing TypeScript itself, which hides a gap in the package's dependencies.
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, HOME: scratch, CI: "1" } });

try {
  run("npm", ["pack", "--silent", "--pack-destination", scratch], dist);
  const tarball = fs.readdirSync(scratch).find((name) => name.endsWith(".tgz"));
  run("tar", ["-xzf", tarball], scratch);
  const app = path.join(scratch, "package");
  run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], app);
  run(process.execPath, ["scripts/temmo.mjs", "--help"], app);
  run(process.execPath, ["deploy/build-ui.mjs"], app);
  console.log(`package: ${tarball} installs and builds its web app`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
