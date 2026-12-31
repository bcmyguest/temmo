// Serves a built demo as GitHub Pages does, and opens pages that record what goes wrong.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

export const PREFIX = "/temmo/demo/";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png" };

/** Serves dir under /temmo/demo/ and nothing else; returns the demo's address and a close(). */
export async function serveDemo(dir) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (!path.startsWith(PREFIX)) { res.writeHead(404).end(); return; }
    let file = join(dir, normalize(path.slice(PREFIX.length)));
    if (file.endsWith("/") || (existsSync(file) && statSync(file).isDirectory())) file = join(file, "index.html");
    if (!file.startsWith(dir) || !existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}${PREFIX}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** A page whose problems list holds every page error, console error, failed status and request that leaves the demo. */
export async function watchedPage(browser, base, size = { width: 390, height: 844 }) {
  const phone = size.width < 768;
  const page = await browser.newPage({ viewport: size, isMobile: phone, hasTouch: phone });
  page.problems = [];
  page.on("pageerror", error => page.problems.push("page error: " + error.message));
  page.on("console", message => { if (message.type() === "error") page.problems.push("console: " + message.text()); });
  page.on("response", response => { if (response.status() >= 400) page.problems.push(`${response.status()} ${response.url()}`); });
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return;
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith(PREFIX)) page.problems.push("request outside the demo: " + request.url());
  });
  return page;
}
