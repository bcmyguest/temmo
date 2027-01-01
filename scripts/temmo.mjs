#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appCli } from "../lib/npm-app.ts";
import { missingPrerequisites, nodeTooOld } from "../lib/setup-prereqs.ts";

const argv = process.argv.slice(2);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { cli, note } = ["setup", "uninstall"].includes(argv[0]) ? { cli: "", note: "" } : appCli(root, process.env.HOME);
// help and postgres come before setup in the quick start.
if (note && (cli || ![undefined, "help", "--help", "-h", "postgres"].includes(argv[0]))) console.error(note);
if (argv[0] === "setup" && nodeTooOld()) {
  // The rest of the CLI does not load on an older Node, so this lists everything that is missing and stops.
  console.error(["Missing on this machine:", ...missingPrerequisites({}).map((line) => `  - ${line}`), "Install these, then run setup again."].join("\n"));
  process.exitCode = 1;
} else if (cli) await import(pathToFileURL(cli).href);
else process.exitCode = await (await import("../lib/cli.ts")).runCli(argv);
