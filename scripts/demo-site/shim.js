// Runs before the app. Answers its same-origin API from the recording, keeps streams open, and sends nothing.
(() => {
  "use strict";
  const data = window.__TEMMO_DEMO__ || { recordedAt: Date.now(), entries: {} };
  // Whole seconds, so times kept in seconds and in milliseconds move by the same amount.
  const delta = Math.round((Date.now() - data.recordedAt) / 1000) * 1000;
  const recorded = data.recordedAt / 1000;
  const SPAN = 40 * 24 * 60 * 60;
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  // rev and fresh name a diff's edition, which holds times; the demo has one edition.
  const VOLATILE = /^(cursor|since|after|seq|nonce|ts|t|now|rev|fresh|_)$/;
  const NOTICE = "This is a demo. Nothing is sent.";
  const NO_START = "Demo: no agent starts. Samples only.";
  const NOTICE_MS = 6000;
  // Asked at use: this script runs before the page's viewport width is set.
  const phone = () => !window.matchMedia("(min-width: 768px)").matches;
  const entries = data.entries;
  let banner = null;

  const shiftNumber = (value) => {
    if (value >= 1e12 && value < 1e13) return value + delta;
    return Number.isInteger(value) && Math.abs(value - recorded) < SPAN ? value + delta / 1000 : value;
  };
  // Moves recorded times (epoch ms, epoch seconds and ISO strings) so the newest reads as now.
  const shift = (value) => {
    if (typeof value === "number") return shiftNumber(value);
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
      for (const key of Object.keys(value)) {
        // The app opens a thread's diff over its chat when the thread names a worktree; on a phone the visitor sees the chat first.
        if (phone() && key === "worktree" && Array.isArray(value.sessions)) continue;
        out[key] = shift(value[key]);
      }
      return out;
    }
    return value;
  };

  // The JSON payloads of a recorded event stream's data lines, shifted by the caller.
  const payloadOf = (line) => {
    if (line.indexOf("data:") !== 0) return undefined;
    try {
      return JSON.parse(line.slice(5));
    } catch {
      return undefined;
    }
  };
  const framesOf = (entry) => {
    if (!entry.shifted) {
      entry.shifted = entry.frames.split("\n").map((line) => {
        const payload = payloadOf(line);
        return payload === undefined ? line : "data: " + JSON.stringify(shift(payload));
      }).join("\n");
    }
    return entry.shifted;
  };
  const bodyOf = (entry) => entry.type.indexOf("json") >= 0 ? JSON.stringify(shift(JSON.parse(entry.body))) : entry.body;
  // Response headers the app reads; a header time is never ahead of the visitor's clock.
  const headersOf = (entry) => {
    const headers = { "Content-Type": entry.type };
    for (const name of Object.keys(entry.headers || {})) headers[name] = String(shift(/^\d+$/.test(entry.headers[name]) ? Number(entry.headers[name]) : entry.headers[name]));
    return headers;
  };

  // The recording key: path plus the query without volatile parameters, sorted. Same rule as capture.mjs.
  const keyOf = (url) => {
    const kept = [];
    url.searchParams.forEach((value, name) => {
      if (!VOLATILE.test(name)) kept.push([name, value]);
    });
    kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return url.pathname + (kept.length ? "?" + new URLSearchParams(kept).toString() : "");
  };

  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

  // A stream sends what was recorded, then stays open without another frame.
  const stream = (frames) => {
    const bytes = new TextEncoder().encode(frames);
    return new Response(new ReadableStream({ start (controller) { controller.enqueue(bytes); } }), {
      status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" },
    });
  };

  // Every recorded thread message once, newest first, for Search messages.
  let threadMessages = null;
  const messages = () => {
    if (threadMessages) return threadMessages;
    threadMessages = [];
    for (const key of Object.keys(entries)) {
      const query = new URLSearchParams(key.split("?")[1]);
      if (!entries[key].stream || !query.get("thread")) continue;
      const frame = framesOf(entries[key]).split("\n").map(payloadOf).find((item) => item && item.snapshot);
      if (!frame) continue;
      const thread = (frame.snapshot.threads || []).find((item) => item.id === query.get("thread"));
      for (const message of frame.snapshot.messages || []) {
        if (message.kind === "Message") threadMessages.push({ message, project: query.get("project"), thread: { id: query.get("thread"), title: thread ? thread.title : "" } });
      }
    }
    return threadMessages.sort((a, b) => b.message.time - a.message.time);
  };
  const search = (query) => {
    const words = String(query || "").toLowerCase().replace(/["“”]/g, "").trim();
    const hits = !words ? [] : messages().flatMap(({ message, project, thread }) => {
      const at = message.body.toLowerCase().indexOf(words);
      if (at < 0) return [];
      const from = Math.max(0, at - 60);
      const parts = [{ text: (from ? "…" : "") + message.body.slice(from, at) }, { text: message.body.slice(at, at + words.length), hit: true }, { text: message.body.slice(at + words.length, at + 160) }];
      return [{ id: message.id, project, time: message.time, session: message.from === "operator" ? message.to : message.from, sender: message.from, thread, parts }];
    });
    return { hits, more: false, pending: 0 };
  };

  const recordedJson = (key) => entries[key] ? JSON.parse(bodyOf(entries[key])) : {};
  // A typed branch or worktree search filters the recorded full list.
  const refs = (url) => {
    const words = url.searchParams.get("q").toLowerCase();
    url.searchParams.set("q", "");
    const found = recordedJson(keyOf(url));
    if (found.branches) found.branches = found.branches.filter((item) => item.name.toLowerCase().includes(words));
    if (found.worktrees) found.worktrees = found.worktrees.filter((item) => (item.branch + " " + item.path).toLowerCase().includes(words));
    return json(200, found);
  };
  // A start opens a recorded session: of the picked thread, else of the picked harness, else the project's first.
  const sampleOf = (body) => {
    const own = (data.sessions || []).filter((item) => item.project === body.project && (!body.thread || item.thread === body.thread));
    return (own.find((item) => item.address.split("#")[0] === body.harness) || own[0] || {}).address;
  };
  // Comparing opens the project's recorded comparison; its results are read, and nothing else about it changes.
  const compare = (body) => {
    if (body.op === "start") {
      const key = Object.keys(entries).find((item) => item.startsWith("/api/compare?project=" + body.project + "&thread=") && JSON.parse(entries[item].body).comparison);
      return key ? json(200, recordedJson(key)) : json(409, { error: "This is a demo. No agents start. A sample comparison is in harbor-web." });
    }
    const read = entries["POST /api/compare " + JSON.stringify({ op: body.op, project: body.project, thread: body.thread })];
    return read ? json(200, JSON.parse(bodyOf(read))) : json(409, { error: "This is a demo. Nothing changes." });
  };
  // What each write answers. The rest get DEMO, which the app shows as "Demo · Nothing is sent."
  const DEMO = { ok: true, demo: true, status: "Demo", detail: "Nothing is sent." };
  const ANSWERS = {
    "/api/start": (body) => ({ status: "started", session: sampleOf(body), detail: NO_START, warning: "this is a demo, so no agent starts" }),
    "/api/repos": () => ({ status: "This is a demo. No repo opens." }),
    "/api/create-pr": () => ({ status: "This is a demo", url: "no pull request opens" }),
    "/api/search": (body) => search(body.query),
    "/api/around": (body) => ({ messages: messages().filter((item) => item.thread.id === body.thread).map((item) => item.message).reverse() }),
    "/api/login": () => ({ login: null }),
    "/api/limit-plan": () => ({ removed: [] }),
    "/api/factory": (body) => ({ factory: Object.assign({}, recordedJson("/api/factory-status?project=" + encodeURIComponent(body.project)).factory, body.state ? { state: body.state } : {}) }),
    "/api/project-info": (body) => Object.assign(recordedJson("/api/project-info?project=" + encodeURIComponent(body.project)), { name: body.name }),
  };
  // Reads the app sends as POST; they are no visitor's send, so they raise no notice.
  const READS = /^\/api\/(search|around|models|commands|login)$/;
  const answer = (method, url, text) => {
    let body = {};
    try {
      body = JSON.parse(text) || {};
    } catch {}
    const entry = entries["POST " + url.pathname + " " + JSON.stringify(body)];
    if (entry) return new Response(bodyOf(entry), { status: 200, headers: headersOf(entry) });
    if (url.pathname === "/api/models") return json(200, {});
    if (url.pathname === "/api/commands") return json(200, { commands: [] });
    if (url.pathname === "/api/compare") return compare(body);
    if (ANSWERS[url.pathname]) return json(200, ANSWERS[url.pathname](body));
    // A setting answers with its new value, so the switch moves for this visit only.
    if (method === "PUT") return json(200, Object.assign(recordedJson(url.pathname), body));
    return json(200, DEMO);
  };

  // Only a write that follows a press or key is a visitor's send; the app's own writes on open stay silent.
  let lastInput = 0;
  for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => { lastInput = Date.now(); }, true);
  const notice = (text) => {
    if (!banner) return;
    banner.textContent = text;
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => {
      banner.textContent = "Demo with sample data";
    }, NOTICE_MS);
  };
  // A link that leaves the app names an invented page, so it says so instead of opening one.
  document.addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest("a[href]");
    if (!link || (link.origin === location.origin && link.target !== "_blank")) return;
    event.preventDefault();
    event.stopPropagation();
    notice("This is a demo. The link opens nothing.");
  }, true);

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const raw = typeof input === "string" ? input : input.url || String(input);
    const url = new URL(raw, location.href);
    const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (url.origin !== location.origin) return json(403, { error: "This part is not in the demo" });
    if (method !== "GET") {
      const quiet = READS.test(url.pathname) || (url.pathname === "/api/thread" && /"op":"seen"/.test(init.body)) || /^\/api\/(home-seen|shipped-seen)$/.test(url.pathname) || (url.pathname === "/api/compare" && /"op":"(checks|review)"/.test(init.body) && !/"(again":true|commands")/.test(init.body));
      const starts = url.pathname === "/api/start" || (url.pathname === "/api/compare" && /"op":"start"/.test(init.body));
      if (!quiet && Date.now() - lastInput < 2000) notice(starts ? NO_START : NOTICE);
      return answer(method, url, init && init.body);
    }
    if (url.pathname.indexOf("/api/") !== 0) return realFetch(url.href, init);
    if (url.pathname === "/api/refs" && url.searchParams.get("q")) return refs(url);
    const entry = entries[keyOf(url)];
    if (entry && entry.stream) return stream(framesOf(entry));
    if (entry) return new Response(bodyOf(entry), { status: entry.status, headers: headersOf(entry) });
    // Logged as an error so a test sees a request the recording lacks.
    console.error("Not recorded in the demo: " + keyOf(url));
    if (url.pathname === "/api/events") return stream('event: problem\ndata: {"error":"This part is not in the demo"}\n\n');
    return json(404, { error: "This part is not in the demo" });
  };
  navigator.sendBeacon = () => true;
  // Service workers and push stay off: the app reads them as unsupported.
  delete Navigator.prototype.serviceWorker;
  if (window.Notification) {
    window.Notification.requestPermission = () => Promise.resolve("default");
  }

  const mount = () => {
    const style = document.createElement("style");
    style.textContent = "#demo-banner{position:fixed;top:0;left:0;right:0;z-index:2147483000;height:28px;display:flex;align-items:center;justify-content:center;background:#1e1b4b;color:#e0e7ff;font:600 12px/1 system-ui,sans-serif;letter-spacing:.01em}.h-dvh{height:calc(100dvh - 28px)!important;margin-top:28px!important}.min-h-dvh{min-height:calc(100dvh - 28px)!important;margin-top:28px!important}.fixed[data-slot=sheet-content][data-side=left],.fixed[data-slot=sheet-content][data-side=right]{top:28px!important;height:calc(100dvh - 28px)!important}";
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
