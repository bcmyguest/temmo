// Request spans of a local UI server, off unless preloaded:
//   TEMMO_TRACE_FILE=/tmp/spans.jsonl node --import ./tools/screen-trace.mjs node_modules/next/dist/bin/next start web
// Each line is one span: an HTTP request, a child process, a database statement or an outgoing call. A request also
// carries its file reads and the longest time the event loop stood still. TEMMO_TRACE_OTLP=http://127.0.0.1:4318 sends
// the same spans to a loopback OpenTelemetry viewer such as Jaeger. Names carry no query values, bodies or arguments.
import { AsyncLocalStorage } from "node:async_hooks";
import childProcess from "node:child_process";
import { randomBytes } from "node:crypto";
import dc from "node:diagnostics_channel";
import fs from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";
import { StatementSync } from "node:sqlite";

const FILE = process.env.TEMMO_TRACE_FILE;
const OTLP = process.env.TEMMO_TRACE_OTLP;
const FLUSH_MS = 500;
const TICK_MS = 5;
const STALL_MS = 20;
const SLOW_QUERY_MS = 1;
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const store = new AsyncLocalStorage();
const open = new Set();
const calls = new WeakMap();
let pending = [];

if (OTLP && !LOOPBACK.includes(new URL(OTLP).hostname)) throw new Error("TEMMO_TRACE_OTLP must be a loopback address");

const id = bytes => randomBytes(bytes).toString("hex");
const wall = at => Math.round((performance.timeOrigin + at) * 1000) / 1000;

function record(name, start, end, attributes = {}, parent = store.getStore(), span = id(8)) {
  pending.push({ trace: parent?.trace ?? id(16), span, parent: parent?.span, name, start: wall(start), ms: Math.round((end - start) * 100) / 100, ...attributes });
}

/** The program and its subcommand, never its other arguments. */
function commandName(file, args) {
  const words = Array.isArray(args) ? args.filter((arg, i) => !String(arg).startsWith("-") && args[i - 1] !== "-C" && args[i - 1] !== "-c") : [];
  return ["exec", String(file).split("/").at(-1), ...words.slice(0, /gh$/.test(file) ? 2 : 1)].join(" ").slice(0, 60);
}

for (const name of ["execFileSync", "spawnSync"]) {
  const real = childProcess[name];
  childProcess[name] = (file, args, ...rest) => {
    const start = performance.now();
    try { return real(file, args, ...rest); } finally { record(commandName(file, args), start, performance.now(), { sync: true }); }
  };
}
const spawn = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  const start = performance.now(), parent = store.getStore();
  this.once("close", () => record(commandName(options.file, options.args?.slice(1)), start, performance.now(), {}, parent));
  return spawn.call(this, options);
};
for (const name of ["readFileSync", "readdirSync", "statSync", "existsSync"]) {
  const real = fs[name];
  fs[name] = Object.assign(function (...args) {
    const start = performance.now();
    const value = real.apply(this, args);
    for (const request of open) {
      request.files += 1;
      request.fileMs += performance.now() - start;
      if (name === "readFileSync") request.fileBytes += value?.length ?? 0;
    }
    return value;
  }, real);
}
syncBuiltinESMExports();
for (const name of ["all", "get", "run"]) {
  const real = StatementSync.prototype[name];
  StatementSync.prototype[name] = function (...args) {
    const start = performance.now();
    const value = real.apply(this, args), end = performance.now();
    for (const request of open) request.queries += 1;
    if (end - start >= SLOW_QUERY_MS) record("sqlite " + this.sourceSQL.trim().slice(0, 70).replace(/\s+/g, " "), start, end, { sync: true, rows: Array.isArray(value) ? value.length : undefined });
    return value;
  };
}
dc.subscribe("undici:request:create", ({ request }) => calls.set(request, { start: performance.now(), parent: store.getStore() }));
dc.subscribe("undici:request:trailers", ({ request }) => {
  const call = calls.get(request);
  if (call) record(`fetch ${request.method} ${request.path.split("?")[0].replace(/[^/]{24,}/g, "ID")}`, call.start, performance.now(), {}, call.parent);
});

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, request, response) {
  if (event !== "request") return emit.apply(this, arguments);
  const url = new URL(request.url, "http://local");
  const [, trace, parent] = /^00-([0-9a-f]{32})-([0-9a-f]{16})-/.exec(request.headers.traceparent || "") || [];
  const span = { trace: trace ?? id(16), span: id(8), files: 0, fileMs: 0, fileBytes: 0, queries: 0, stallMs: 0 };
  const start = performance.now();
  // A stream stays open, so its span ends at its first bytes.
  const stream = url.pathname === "/api/events" ? " " + (url.searchParams.get("view") || (url.searchParams.has("thread") ? "thread" : "project")) : "";
  let bytes = 0, first = 0;
  const count = chunk => {
    if (!chunk || typeof chunk === "function") return;
    first ||= performance.now();
    bytes += chunk.length ?? 0;
  };
  const settle = () => {
    if (!open.delete(span)) return;
    const { files, fileMs, fileBytes, queries, stallMs } = span;
    record(`${request.method} ${url.pathname}${stream}`, start, (stream && first) || performance.now(),
      { kind: "server", status: response.statusCode, bytes, files, fileMs: Math.round(fileMs), fileBytes, queries, stallMs: Math.round(stallMs) }, { trace: span.trace, span: parent }, span.span);
  };
  const { write, end } = response;
  response.write = function (chunk, ...rest) {
    count(chunk);
    if (stream && bytes) queueMicrotask(settle);
    return write.call(this, chunk, ...rest);
  };
  response.end = function (chunk, ...rest) { count(chunk); return end.call(this, chunk, ...rest); };
  response.once("close", settle);
  open.add(span);
  return store.run(span, () => emit.apply(this, arguments));
};

let tick = performance.now();
setInterval(() => {
  const now = performance.now(), late = now - tick - TICK_MS;
  tick = now;
  if (late < STALL_MS) return;
  record("event loop stall", now - late, now, { requests: open.size }, { trace: id(16) });
  for (const request of open) request.stallMs = Math.max(request.stallMs, late);
}, TICK_MS).unref();

/** One OTLP/JSON span, so a viewer needs no client library here. */
function otlp({ trace, span, parent, name, start, ms, kind, ...rest }) {
  const nano = at => String(BigInt(Math.round(at * 1000)) * 1000n);
  return { traceId: trace, spanId: span, parentSpanId: parent, name, kind: kind === "server" ? 2 : 1, startTimeUnixNano: nano(start), endTimeUnixNano: nano(start + ms),
    attributes: Object.entries(rest).filter(([, value]) => value !== undefined).map(([key, value]) => ({ key, value: typeof value === "number" ? { doubleValue: value } : { stringValue: String(value) } })) };
}

function flush() {
  const spans = pending;
  pending = [];
  if (!spans.length) return;
  if (FILE) fs.appendFileSync(FILE, spans.map(span => JSON.stringify(span)).join("\n") + "\n");
  if (!OTLP) return;
  const resource = { attributes: [{ key: "service.name", value: { stringValue: "temmo-ui" } }] };
  store.exit(() => fetch(OTLP + "/v1/traces", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ spans: spans.map(otlp) }] }] }) }).catch(() => {}));
}
setInterval(flush, FLUSH_MS).unref();
process.once("exit", flush);
