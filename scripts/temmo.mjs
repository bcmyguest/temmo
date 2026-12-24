#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appCli } from "../lib/npm-app.ts";

const argv = process.argv.slice(2);
const app = argv[0] === "setup" ? "" : appCli(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), process.env.HOME ?? "");
if (app) await import(pathToFileURL(app).href);
else process.exitCode = await (await import("../lib/cli.ts")).runCli(argv);
