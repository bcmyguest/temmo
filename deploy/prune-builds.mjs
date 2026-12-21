// Prune old UI builds without building: the same rule deploy/build-ui.mjs applies after each publish. Useful when the
// folder has already grown, or from a timer.
//   node deploy/prune-builds.mjs [--keep N]
import { fileURLToPath } from "node:url";
import path from "node:path";
import { humanBytes, KEEP, pruneBuilds } from "../lib/ui-builds.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const at = argv.indexOf("--keep");
const keep = at >= 0 ? Number(argv[at + 1]) : KEEP;
if (!Number.isInteger(keep) || keep < 0) {
  console.error("usage: prune-builds [--keep N]");
  process.exit(2);
}
const builds = path.join(root, "web", ".next-builds");
const { removed, kept, bytes } = pruneBuilds(builds, { keep, log: (line) => console.log(`builds: ${line}`) });
if (!removed.length) console.log(`builds: nothing to remove; keeping ${kept.length} (${kept.join(", ")})`);
else console.log(`builds: removed ${removed.length} build(s), ${humanBytes(bytes)} reclaimed; kept ${kept.join(", ")}`);
