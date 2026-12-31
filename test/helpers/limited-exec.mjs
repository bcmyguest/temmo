#!/usr/bin/env node
// Runs argv the way `openshell sandbox exec` 0.1.9 does: past 4 MiB of stdin in total it stops forwarding, ends the command's stdin and exits 1.
import { spawn } from "node:child_process";

const LIMIT = 4 * 1024 * 1024;
const [command, ...args] = process.argv.slice(2);
// node --test runs every file under test/; without a command there is nothing to run.
if (!command) process.exit(0);
const child = spawn(command, args, { stdio: ["pipe", "inherit", "inherit"] });
let total = 0;
let over = false;
child.stdin.on("error", () => {});
process.stdin.on("data", (chunk) => {
  if (over) return;
  total += chunk.length;
  if (total <= LIMIT) return void child.stdin.write(chunk);
  over = true;
  process.stderr.write("Error: × streamed stdin exceeds the 4 MiB limit; the command may have processed partial input\n");
  child.stdin.end();
});
process.stdin.on("end", () => child.stdin.end());
process.once("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(over ? 1 : code ?? 1));
