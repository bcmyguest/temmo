import assert from "node:assert/strict";
import { get } from "node:http";
import { test } from "node:test";
import { createGunzip } from "node:zlib";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const open = (url, headers) => new Promise((resolve, reject) => get(url, { headers }, resolve).on("error", reject));

test("the built server labels the gzipped event stream and sends its first frames at once", {
  skip: process.env.TEMMO_BROWSER_TEST !== "1",
  timeout: 30_000,
}, async (t) => {
  const fixture = await phoneFixture();
  t.after(() => fixture.close());
  const url = fixture.url + "/api/events?project=" + fixture.project + "&level=project";

  const zipped = await open(url, { "accept-encoding": "gzip, br" });
  t.after(() => zipped.destroy());
  assert.equal(zipped.headers["content-encoding"], "gzip");
  let text = "";
  for await (const chunk of zipped.pipe(createGunzip())) {
    text += chunk;
    if (text.includes("STATE_SNAPSHOT") && text.endsWith("\n\n")) break;
  }
  assert.match(text, /STATE_SNAPSHOT/);

  const plain = await open(url, {});
  t.after(() => plain.destroy());
  assert.equal(plain.headers["content-encoding"], undefined);
});
