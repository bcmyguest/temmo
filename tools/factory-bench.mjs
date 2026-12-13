// Repo-only dev tool: builds the factory benchmark manifest from a task store file.
// usage: node tools/factory-bench.mjs manifest <store.json> [--max N]
import { readFileSync } from "node:fs";
import { buildManifest } from "../lib/factory-bench/manifest.ts";

const USAGE = "usage: factory-bench manifest <store.json> [--max N]";

function main(argv) {
  const [command, file, ...rest] = argv;
  if (command !== "manifest" || !file) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  let max;
  const flag = rest.indexOf("--max");
  if (flag !== -1) {
    max = Number(rest[flag + 1]);
    if (!Number.isSafeInteger(max) || max < 1) {
      process.stderr.write("factory-bench: --max takes a positive integer\n");
      return 2;
    }
  }
  const doc = JSON.parse(readFileSync(file, "utf8"));
  process.stdout.write(`${JSON.stringify(buildManifest(doc.tasks ?? [], { max }), null, 2)}\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
