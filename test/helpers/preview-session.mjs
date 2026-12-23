// A stand-in for a harness process: it starts one child that serves HTTP and WebSocket upgrades, as a dev server does.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER = `
const http = require("node:http");
const s = http.createServer((q, r) => {
  if (q.url === "/away") { r.writeHead(302, { location: "http://localhost:" + s.address().port + "/there" }); return r.end(); }
  if (q.url === "/bye") { r.end("bye"); return s.close(() => process.exit(0)); }
  r.writeHead(200, { "content-type": "application/json", "set-cookie": ["app=1", "temmo-preview-x=stolen"] });
  r.end(JSON.stringify({ url: q.url, headers: q.headers }));
});
s.on("upgrade", (q, k) => { k.write("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\n\\r\\nhello"); k.on("data", d => k.write(d)); k.on("error", () => {}); });
s.listen(0, process.argv[1], () => process.send({ port: s.address().port }));`;

/** Starts the pair and resolves the parent's pid, the child's port and a stop function. */
export async function sessionProcess(t, { host = "127.0.0.1" } = {}) {
  const parent = spawn(process.execPath, [fileURLToPath(import.meta.url), "run", host], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const stop = () => { if (parent.connected) parent.disconnect(); };
  t.after(stop);
  const { port } = await new Promise((resolve, reject) => { parent.once("message", resolve); parent.once("exit", () => reject(new Error("the session process exited"))); });
  return { pid: parent.pid, port, stop };
}

if (process.argv[2] === "run") {
  const child = spawn(process.execPath, ["-e", SERVER, process.argv[3]], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  child.on("message", (m) => process.send(m));
  process.on("disconnect", () => { child.kill("SIGKILL"); process.exit(0); });
}
