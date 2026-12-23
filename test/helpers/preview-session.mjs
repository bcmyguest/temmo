// A stand-in for a harness process: it starts one child that serves HTTP and WebSocket upgrades, as a dev server does.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER = `
const http = require("node:http");
const s = http.createServer((q, r) => {
  if (q.url === "/away") { r.writeHead(302, { location: "http://localhost:" + s.address().port + "/there" }); return r.end(); }
  if (q.url === "/bye") { r.end("bye"); return s.close(() => process.exit(0)); }
  r.writeHead(200, { "content-type": "application/json", "set-cookie": ["app=1", "temmo-preview-x=stolen", "=temmo-preview-y=stolen", " = temmo-preview-z=stolen"] });
  r.end(JSON.stringify({ url: q.url, headers: q.headers }));
});
s.on("upgrade", (q, k) => { k.write("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\n\\r\\nhello"); k.on("data", d => k.write(d)); k.on("error", () => {}); });
s.listen(0, process.argv[1], () => process.send({ port: s.address().port }));`;

/**
 * Starts the pair and resolves the parent's pid, the child's port and a stop function. `label` joins the child's
 * environment; `detached` puts the child in its own session and ends the parent, as `setsid` from an exiting shell does.
 */
export async function sessionProcess(t, { host = "127.0.0.1", label = {}, detached = false } = {}) {
  const parent = spawn(process.execPath, [fileURLToPath(import.meta.url), "run", host, detached ? "detached" : ""], { env: { ...unlabelled(), ...label }, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  let child = 0;
  const stop = () => {
    if (parent.connected) parent.disconnect();
    if (detached && child) try { process.kill(child, "SIGKILL"); } catch { /* already gone */ }
    child = 0;
  };
  t.after(stop);
  const exited = new Promise((resolve) => { parent.once("exit", resolve); });
  const { port, pid } = await new Promise((resolve, reject) => { parent.once("message", resolve); parent.once("exit", () => reject(new Error("the session process exited"))); });
  child = pid;
  if (detached) await exited;
  return { pid: parent.pid, port, stop };
}

// The suite may itself run in an agent's shell, whose session ids must not reach the stand-in.
function unlabelled() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE_CODE|CODEX|CURSOR|GROK|OPENCODE|PI)_/.test(key)));
}

if (process.argv[2] === "run") {
  const detached = process.argv[4] === "detached";
  const child = spawn(process.execPath, ["-e", SERVER, process.argv[3]], { detached, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  child.on("message", (m) => process.send({ ...m, pid: child.pid }, () => { if (detached) process.exit(0); }));
  process.on("disconnect", () => { if (!detached) child.kill("SIGKILL"); process.exit(0); });
}
