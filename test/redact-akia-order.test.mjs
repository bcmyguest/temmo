// The AKIA shape row must run after the token-prefix row, or a token that contains -AKIA masks only in part.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskSecrets, REDACTED } from "../lib/redact.ts";

const mask = (text) => maskSecrets(text, []);

// Made-up keys: AKIA or ASIA followed by 16 made-up uppercase alphanumerics.
const AKIA_KEY = "AKIAZ9Y6X5W4V3U2T1";
const ASIA_KEY = "ASIAZ9Y6X5W4V3U2T1";

test("maskSecrets masks a token containing -AKIA whole", () => {
  for (const text of [
    `key sk-${AKIA_KEY} used`,
    `key xoxb-1234-${AKIA_KEY} used`,
    `key tk_-AKIAZ9Y6X5W4V3U2T1 used`,
  ]) assert.equal(mask(text), `key ${REDACTED} used`, text);
});

test("maskSecrets still masks a plain AKIA or ASIA key", () => {
  assert.equal(mask(`the key ${AKIA_KEY} expired`), `the key ${REDACTED} expired`);
  assert.equal(mask(`the key ${ASIA_KEY} expired`), `the key ${REDACTED} expired`);
});
