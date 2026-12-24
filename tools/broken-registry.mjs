#!/usr/bin/env node
/**
 * An npm registry for install tests: registry.npmjs.org, plus a newer in-range release of one package that cannot install.
 * node tools/broken-registry.mjs <package>   prints its URL, serves until killed
 */
import http from "node:http";

const UPSTREAM = "https://registry.npmjs.org";
const broken = process.argv[2];

http.createServer(async (req, res) => {
  if (req.url.includes("/-/")) { res.writeHead(302, { location: UPSTREAM + req.url }).end(); return; }
  try {
    const reply = await fetch(UPSTREAM + req.url, { headers: { accept: req.headers.accept ?? "application/json" } });
    let body = Buffer.from(await reply.arrayBuffer());
    if (reply.ok && decodeURIComponent(req.url.slice(1)) === broken) {
      const doc = JSON.parse(body);
      const latest = doc["dist-tags"].latest;
      const next = latest.replace(/\d+$/, (patch) => String(Number(patch) + 1));
      doc.versions[next] = { ...doc.versions[latest], version: next, dependencies: { "@temmo/cli": "999.0.0" } };
      doc["dist-tags"].latest = next;
      body = Buffer.from(JSON.stringify(doc));
    }
    res.writeHead(reply.status, { "content-type": "application/json" }).end(body);
  } catch (error) { res.writeHead(502).end(String(error)); }
}).listen(0, "127.0.0.1", function () { console.log(`http://127.0.0.1:${this.address().port}`); });
