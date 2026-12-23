// The credential shapes maskSecrets hides without knowing the value, and the ordinary text beside each that must stay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskSecrets, REDACTED } from "../lib/redact.ts";

const mask = (text) => maskSecrets(text, []);

for (const [name, text, masked] of [
  ["a password in a sentence", "the password is hunter2hunter2, use it", `the password is ${REDACTED}, use it`],
  ["a quoted password in a sentence", 'Password is "hunter2hunter2".', `Password is "${REDACTED}".`],
  ["mysql's attached password", "mysql -u root -pS3cretPassw0rd! shop", `mysql -u root -p${REDACTED} shop`],
  ["a short or quoted mysqldump password", "mysqldump -p'a b' shop", `mysqldump -p${REDACTED} shop`],
  ["a mysql password after a line continuation", "mysql -h db \\\n  -proot shop", `mysql -h db \\\n  -p${REDACTED} shop`],
  ["a Cookie header", "curl -H 'Cookie: theme=dark; session=abcdef0123456789' https://x", `curl -H 'Cookie: ${REDACTED}' https://x`],
  ["a Set-Cookie header", "Set-Cookie: sid=abcdef0123456789; Path=/\nok", `Set-Cookie: ${REDACTED}\nok`],
  ["a cookie in JSON", '{"cookie":"session=abcdef0123456789","a":1}', `{"cookie":"${REDACTED}","a":1}`],
  ["an _AUTH variable", "export ANTHROPIC_AUTH=zzzzzzzzzzzzzzzzzzzz", `export ANTHROPIC_AUTH=${REDACTED}`],
]) test(`maskSecrets hides ${name}`, () => assert.equal(mask(text), masked));

test("maskSecrets leaves text that only resembles those shapes", () => {
  for (const text of [
    "the password is required for step2", "the token is refreshed hourly", "mysql -u root -p shop", "mysql --port 3306 shop", "mkdir -parents; mysql shop",
    "Cookie: none of these are set", "the cookie: a small biscuit", "NEXT_AUTH=disabled", "CODEX_AUTH=/home/someone/.codex/auth.json", "OAUTH=1",
  ]) assert.equal(mask(text), text);
});
