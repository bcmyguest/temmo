// One preview's HTTP gateway (docs/previews.md): it listens on the tailnet address and proxies one fixed loopback port to the holder of its cookie.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { inTailnet } from "../../lib/previews.ts";

const ENTER = "/__temmo_preview";
const COOKIE = "temmo-preview-";
// A browser stores the nameless `=temmo-preview-x=y` as a cookie it sends back as `temmo-preview-x=y`.
const CLAIMS_COOKIE = new RegExp(`^[\\s=]*${COOKIE}`);
const TICKET_TTL_MS = 60_000;
const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "proxy-connection"]);
const PLAIN = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" };

export type Gateway = { ticket: () => string; close: () => void };
type Options = {
  id: string; address: string; upstream: { host: string; port: number };
  /** The port the dev server believes it serves, for its Host header. */
  port: number; maxAgeMs: number;
  /** Runs before each request; false refuses it (the owner closes the gateway). */
  allowed: () => boolean;
};

const secret = () => randomBytes(32).toString("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const pairs = (header = "") => header.split(";").map((pair) => pair.trim()).filter(Boolean);

/** Whether a peer may use a gateway on `address`: Linux accepts packets for the tailnet address on any interface. */
export const peerAllowed = (address: string, peer = ""): boolean => address.startsWith("127.") ? peer === address : inTailnet(peer);

/** Listens on a random port of `address`; rejects when the address cannot be bound. */
export async function openGateway({ id, address, upstream, port, maxAgeMs, allowed }: Options): Promise<Gateway> {
  const name = COOKIE + id;
  const value = secret();
  const tickets = new Map<string, number>();
  const sockets = new Set<Duplex>();
  const server = http.createServer({ requestTimeout: 0 });
  let origin = "";

  function refusal(request: IncomingMessage): string | null {
    if (!peerAllowed(address, request.socket.remoteAddress)) return "This preview is reachable only over the tailnet.";
    if (`http://${request.headers.host}` !== origin) return "Unknown host.";
    if (request.headers.origin !== undefined && request.headers.origin !== origin) return "Unknown origin.";
    return null;
  }
  const holdsCookie = (request: IncomingMessage) => pairs(request.headers.cookie).some((pair) => pair.startsWith(name + "=") && same(pair.slice(name.length + 1), value));

  function enter(url: URL, response: ServerResponse) {
    const key = url.searchParams.get("key") ?? "";
    const expires = tickets.get(key);
    tickets.delete(key);
    if (!expires || expires < Date.now()) return void response.writeHead(403, PLAIN).end("This link was used or has expired. Open the preview from Temmo again.");
    response.writeHead(303, { ...PLAIN, location: "/", "set-cookie": `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}` }).end();
  }

  function forwarded(headers: IncomingHttpHeaders, keep: Record<string, string> = {}): http.OutgoingHttpHeaders {
    const out: http.OutgoingHttpHeaders = Object.fromEntries(Object.entries(headers).filter(([key]) => !HOP.has(key) && key !== "referer"));
    out.host = `localhost:${port}`;
    if (out.origin) out.origin = `http://localhost:${port}`;
    const cookies = pairs(headers.cookie).filter((pair) => !pair.startsWith(COOKIE));
    // Keeps a chunked body framed; without the header Node would send it bare on a GET.
    if (headers["transfer-encoding"]) out["transfer-encoding"] = "chunked";
    if (cookies.length) out.cookie = cookies.join("; ");
    else delete out.cookie;
    return { ...out, ...keep };
  }

  function returned(headers: IncomingHttpHeaders): http.OutgoingHttpHeaders {
    const out: http.OutgoingHttpHeaders = Object.fromEntries(Object.entries(headers).filter(([key]) => !HOP.has(key)));
    const cookies = headers["set-cookie"]?.filter((cookie) => !CLAIMS_COOKIE.test(cookie));
    if (cookies) out["set-cookie"] = cookies;
    if (headers.location) out.location = headers.location.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}(?=/|$)`), "") || "/";
    return out;
  }

  const target = (request: IncomingMessage, headers: http.OutgoingHttpHeaders) =>
    http.request({ host: upstream.host, port: upstream.port, method: request.method, path: request.url, headers, agent: false });

  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    const problem = refusal(request);
    if (problem) return void response.writeHead(403, PLAIN).end(problem);
    const url = URL.canParse(request.url ?? "", origin) ? new URL(request.url ?? "", origin) : null;
    if (!url || !request.url?.startsWith("/")) return void response.writeHead(400, PLAIN).end("Bad request.");
    if (url.pathname === ENTER) return enter(url, response);
    if (!holdsCookie(request)) return void response.writeHead(403, PLAIN).end("Open this preview from its thread in Temmo.");
    if (!allowed()) return void response.writeHead(410, { ...PLAIN, connection: "close" }).end("This preview closed.");
    const proxied = target(request, forwarded(request.headers));
    proxied.on("response", (answer) => {
      response.writeHead(answer.statusCode ?? 502, returned(answer.headers));
      answer.pipe(response);
      answer.on("error", () => response.destroy());
    });
    proxied.on("error", () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, PLAIN).end("The dev server did not answer.");
    });
    response.on("close", () => proxied.destroy());
    request.pipe(proxied);
  });

  // Hot reload runs over a WebSocket: the handshake is checked like any request, then the two sockets are joined.
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    if (refusal(request) || !holdsCookie(request) || !allowed()) return void socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
    sockets.add(socket);
    const proxied = target(request, forwarded(request.headers, { connection: "Upgrade", upgrade: String(request.headers.upgrade) }));
    socket.on("close", () => { sockets.delete(socket); proxied.destroy(); });
    proxied.on("upgrade", (answer, remote, first) => {
      const lines = Object.entries(returned(answer.headers)).flatMap(([key, item]) => [item].flat().map((one) => `${key}: ${one}`));
      socket.write(["HTTP/1.1 101 Switching Protocols", "connection: Upgrade", `upgrade: ${answer.headers.upgrade}`, ...lines, "", ""].join("\r\n"));
      socket.write(first);
      remote.write(head);
      remote.on("error", () => socket.destroy());
      remote.on("close", () => socket.destroy());
      socket.on("close", () => remote.destroy());
      remote.pipe(socket).pipe(remote);
    });
    proxied.on("response", () => socket.destroy());
    proxied.on("error", () => socket.destroy());
    proxied.end();
  });

  server.listen(0, address);
  await once(server, "listening");
  origin = `http://${address}:${(server.address() as AddressInfo).port}`;
  return {
    ticket() {
      for (const [key, expires] of tickets) if (expires < Date.now()) tickets.delete(key);
      const key = secret();
      tickets.set(key, Date.now() + TICKET_TTL_MS);
      return `${origin}${ENTER}?key=${key}`;
    },
    close() {
      server.close();
      server.closeAllConnections();
      for (const socket of sockets) socket.destroy();
    },
  };
}
