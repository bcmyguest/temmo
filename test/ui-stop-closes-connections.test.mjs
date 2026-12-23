import assert from "node:assert/strict";
import { once } from "node:events";
import { Agent, createServer, get } from "node:http";
import { Readable } from "node:stream";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { scaled } from "./helpers/time.mjs";

// Far past any wait below, so a connection kept alive after its stream ends fails the test instead of slowing it.
const KEEP_ALIVE_MS = 600_000;

test("the HTTP server finishes its close once the UI ends an open event stream", { timeout: scaled(20000) }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const ui = createUi({ cfg: loadConfig(env), env });
  const server = createServer({ keepAliveTimeout: KEEP_ALIVE_MS }, (_req, res) => {
    const response = ui.events(new Request("http://127.0.0.1:8795/api/events"));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    Readable.fromWeb(response.body).pipe(res);
  });
  const agent = new Agent({ keepAlive: true });
  t.after(() => { agent.destroy(); server.closeAllConnections(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const request = get({ host: "127.0.0.1", port: server.address().port, agent });
  const [stream] = await once(request, "response");
  await once(stream, "data");
  stream.resume();

  const closed = new Promise((resolve) => server.close(() => resolve(true)));
  ui.close();
  await once(stream, "end");
  const late = new Promise((resolve) => setTimeout(() => resolve(false), scaled(3000)).unref());
  assert.equal(await Promise.race([closed, late]), true, "the ended stream's connection closed too");
});
