// A tailscale on PATH that answers the calls lib/phone.ts makes from one JSON file, and logs every call's
// arguments. The answers use the real tailscale 1.106.6 format: status carries Self.DNSName (no other name
// field), serve status is a document whose Web and Services maps are keyed "host:port", each with Handlers
// keyed by path, and a top-level AllowFunnel map. test/phone.test.mjs drives `temmo phone` through it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Installs the fake in dir and returns it. set() replaces what it answers:
 * { backend, dnsName, serve, serveSeq, statusFail, serveStatusFail, serveFail, offFail }.
 * `serve` is a whole `tailscale serve status --json` document in the real format ({} when nothing is served);
 * `serveSeq` answers each serve status call with the next document of the list (the last one repeats), to
 * simulate the serve state changing between reads;
 * `dnsName` is the machine's MagicDNS name with the trailing dot, exactly as tailscale prints it.
 */
export function fakeTailscale(dir) {
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  const answers = join(binDir, "answers.json");
  const log = join(binDir, "calls.log");
  writeFileSync(log, "");
  writeFileSync(join(binDir, "tailscale"), `#!${process.execPath}
const { readFileSync, appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const a = JSON.parse(readFileSync(${JSON.stringify(answers)}, "utf8"));
const end = text => { console.error(text); process.exit(1); };
if (args[0] === "status" && args[1] === "--json") {
  if (a.statusFail) end(a.statusFail);
  const dnsName = "dnsName" in a ? a.dnsName : "phone-host.tailnet.ts.net.";
  console.log(JSON.stringify({ BackendState: a.backend ?? "Running", Self: { DNSName: dnsName }, MagicDNSSuffix: dnsName.replace(/\\.$/, "") }));
} else if (args[0] === "serve" && args[1] === "status" && args[2] === "--json") {
  if (a.serveStatusFail) end(a.serveStatusFail);
  let doc = a.serve ?? {};
  if (Array.isArray(a.serveSeq) && a.serveSeq.length) {
    const calls = readFileSync(${JSON.stringify(log)}, "utf8").split("\\n")
      .filter((line) => line.includes('"serve"') && line.includes('"status"')).length;
    doc = a.serveSeq[Math.min(calls - 1, a.serveSeq.length - 1)] ?? doc;
  }
  console.log(JSON.stringify(doc));
} else if (args[0] === "serve" && args[args.length - 1] === "off") {
  if (a.offFail) end(a.offFail);
  console.log("off");
} else if (args[0] === "serve") {
  if (a.serveFail) end(a.serveFail);
  console.log("serving");
} else end("tailscale: unknown command");
`, { mode: 0o755 });
  const set = value => writeFileSync(answers, JSON.stringify(value));
  set({});
  return { binDir, set, calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
}
