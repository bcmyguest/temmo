// Runs before the app. Answers its same-origin API from the recording, keeps streams open, and sends nothing.
(() => {
  "use strict";
  const data = window.__TEMMO_DEMO__ || { recordedAt: Date.now(), entries: {} };
  const delta = Date.now() - data.recordedAt;
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  const VOLATILE = /^(cursor|since|after|seq|nonce|ts|t|now|_)$/;
  const NOTICE = "This is a demo. Nothing is sent.";
  let banner = null;

  // Moves recorded timestamps (epoch ms and ISO strings) so the newest reads as now.
  const shift = (value) => {
    if (typeof value === "number") return value >= 1e12 && value < 1e13 ? value + delta : value;
    if (typeof value === "string") {
      if (ISO.test(value)) return new Date(Date.parse(value) + delta).toISOString();
      if (value[0] === "{" || value[0] === "[") {
        try {
          return JSON.stringify(shift(JSON.parse(value)));
        } catch {
          return value;
        }
      }
      return value;
    }
    if (Array.isArray(value)) return value.map(shift);
    if (value && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value)) out[key] = shift(value[key]);
      return out;
    }
    return value;
  };

  // Shifts the JSON on each data line of a recorded event stream.
  const shiftFrames = (text) => text.split("\n").map((line) => {
    if (line.indexOf("data:") !== 0) return line;
    const payload = line.slice(5).replace(/^ /, "");
    try {
      return "data: " + JSON.stringify(shift(JSON.parse(payload)));
    } catch {
      return line;
    }
  }).join("\n");

  // The recording key: path plus the query without volatile parameters, sorted. Same rule as capture.mjs.
  const keyOf = (url) => {
    const kept = [];
    url.searchParams.forEach((value, name) => {
      if (!VOLATILE.test(name)) kept.push([name, value]);
    });
    kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return url.pathname + (kept.length ? "?" + new URLSearchParams(kept).toString() : "");
  };

  const entries = {};
  for (const key of Object.keys(data.entries)) {
    const entry = data.entries[key];
    if (entry.stream) entries[key] = { stream: true, frames: shiftFrames(entry.frames) };
    else {
      const body = entry.type.indexOf("json") >= 0 ? JSON.stringify(shift(JSON.parse(entry.body))) : entry.body;
      entries[key] = { stream: false, status: entry.status, type: entry.type, body };
    }
  }

  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

  // A stream sends what was recorded, then stays open without another frame.
  const stream = (frames) => {
    const bytes = new TextEncoder().encode(frames);
    return new Response(new ReadableStream({ start (controller) { controller.enqueue(bytes); } }), {
      status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" },
    });
  };

  // Only a write that follows a press or key is a visitor's send; the app's own writes on open stay silent.
  let lastInput = 0;
  for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => { lastInput = Date.now(); }, true);
  const notice = () => {
    if (!banner || Date.now() - lastInput > 2000) return;
    banner.textContent = NOTICE;
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => {
      banner.textContent = "Demo with sample data";
    }, 4000);
  };

  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const raw = typeof input === "string" ? input : input.url;
    const url = new URL(raw, location.href);
    const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (url.origin !== location.origin) return Promise.resolve(json(403, { error: "Not in the demo" }));
    if (method !== "GET") {
      notice();
      return Promise.resolve(json(200, { ok: true, demo: true }));
    }
    if (url.pathname.indexOf("/api/") !== 0) return realFetch(url.href, init);
    const entry = entries[keyOf(url)];
    if (entry && entry.stream) return Promise.resolve(stream(entry.frames));
    if (entry) return Promise.resolve(new Response(entry.body, { status: entry.status, headers: { "Content-Type": entry.type } }));
    // A stream the recording lacks ends with a problem event, which the app shows as an error.
    if (url.pathname === "/api/events") return Promise.resolve(stream('event: problem\ndata: {"error":"Not recorded in this demo"}\n\n'));
    // Logged as an error so a test sees a request the recording lacks.
    console.error("Not recorded in the demo: " + url.pathname);
    return Promise.resolve(json(404, { error: "Not in the demo" }));
  };
  navigator.sendBeacon = () => true;
  // Service workers and push stay off: the app reads them as unsupported.
  delete Navigator.prototype.serviceWorker;
  if (window.Notification) {
    window.Notification.requestPermission = () => Promise.resolve("default");
  }

  const mount = () => {
    const style = document.createElement("style");
    style.textContent = "#demo-banner{position:fixed;top:0;left:0;right:0;z-index:2147483000;height:28px;display:flex;align-items:center;justify-content:center;background:#1e1b4b;color:#e0e7ff;font:600 12px/1 system-ui,sans-serif;letter-spacing:.01em}.h-dvh{height:calc(100dvh - 28px)!important;margin-top:28px!important}.min-h-dvh{min-height:calc(100dvh - 28px)!important;margin-top:28px!important}";
    document.head.append(style);
    banner = document.createElement("div");
    banner.id = "demo-banner";
    banner.setAttribute("role", "status");
    banner.textContent = "Demo with sample data";
    document.body.append(banner);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
