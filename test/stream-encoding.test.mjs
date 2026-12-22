// /api/events compresses for clients that accept it, and a frame arrives without waiting for the next one.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { brotliDecompressSync, createBrotliDecompress, createGunzip } from "node:zlib";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { compressStream, streamEncoding } from "../web/server/stream-encoding.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const bytes = text => new TextEncoder().encode(text);

test("streamEncoding prefers brotli and honours q=0", () => {
  assert.equal(streamEncoding("gzip, deflate, br, zstd"), "br");
  assert.equal(streamEncoding("gzip, br;q=0"), "gzip");
  assert.equal(streamEncoding("identity"), null);
  assert.equal(streamEncoding(null), null);
});

for (const [encoding, decoder] of [["br", createBrotliDecompress], ["gzip", createGunzip]]) {
  test(`${encoding}: each frame is readable while the stream stays open`, async () => {
    let source;
    const reader = compressStream(new ReadableStream({ start(c) { source = c; } }), encoding).getReader();
    const plain = decoder();
    plain.setEncoding("utf8");
    void (async () => { for (;;) { const next = await reader.read(); if (next.done) return plain.end(); plain.write(next.value); } })();
    const out = plain[Symbol.asyncIterator]();
    for (const frame of ["data: one\n\n", "data: two\n\n"]) {
      source.enqueue(bytes(frame));
      assert.equal((await out.next()).value, frame);
    }
    source.close();
    assert.equal((await out.next()).done, true);
  });
}

test("a repeated 1 MB snapshot costs under 4 KB", async () => {
  const snapshot = randomBytes(512 * 1024).toString("hex");
  let source;
  const reader = compressStream(new ReadableStream({ start(c) { source = c; } }), "br").getReader();
  source.enqueue(bytes(snapshot));
  source.enqueue(bytes(snapshot));
  source.close();
  const parts = [];
  for (;;) { const next = await reader.read(); if (next.done) break; parts.push(next.value); }
  const whole = Buffer.concat(parts);
  assert.equal(brotliDecompressSync(whole).toString(), snapshot + snapshot);
  const once = compressStream(new Response(snapshot).body, "br");
  assert.ok(whole.length - (await new Response(once).arrayBuffer()).byteLength < 4096);
});

test("cancelling the response cancels the source", async () => {
  let cancelled = false;
  await compressStream(new ReadableStream({ cancel() { cancelled = true; } }), "br").cancel();
  assert.equal(cancelled, true);
});

test("/api/events names its encoding only when the request accepts one", async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator" })) });
  t.after(() => ui.close());
  for (const [accept, expected] of [["br, gzip", "br"], ["identity", null]]) {
    const response = ui.events(new Request("http://localhost/api/events", { headers: { "accept-encoding": accept } }));
    assert.equal(response.headers.get("content-encoding"), expected);
    await response.body.cancel();
  }
});
