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
  ["npm's _auth in the environment", "npm_config__auth=dXNlcjpwYXNz npm ci", `${REDACTED}=${REDACTED} npm ci`],
  ["npm's upper-case _auth", "NPM_CONFIG__AUTH=dXNlcjpwYXNz npm ci", `NPM_CONFIG__AUTH=${REDACTED} npm ci`],
  ["a registry's _auth", "//registry.npmjs.org/:_auth=dXNlcjpwYXNz", `//registry.npmjs.org/:_auth=${REDACTED}`],
  ["a bare padded _auth", "_auth = dGVzdDp0ZXN0MQ==", `_auth = ${REDACTED}`],
  ["MYSQL_PWD", "MYSQL_PWD=root mysql shop", `MYSQL_PWD=${REDACTED} mysql shop`],
  ["a quoted MYSQL_PWD", "export MYSQL_PWD='a b'; mysql", `export MYSQL_PWD=${REDACTED}; mysql`],
  ["sshpass's password", "sshpass -p correcthorse ssh host", `sshpass -p ${REDACTED} ssh host`],
  ["sshpass's attached password", "sshpass -phunter2 git pull", `sshpass -p${REDACTED} git pull`],
  ["redis-cli's password", "redis-cli -h db -p 6379 -a hunter2 ping", `redis-cli -h db -p 6379 -a ${REDACTED} ping`],
  ["redis-cli's quoted password", "redis-cli -a 'correct horse' ping", `redis-cli -a ${REDACTED} ping`],
]) test(`maskSecrets hides ${name}`, () => assert.equal(mask(text), masked));

for (const name of ["npm_config__auth=", "npm_config__authToken=", "npm_config_password=", "hf_api_key=", "tk_secret=", "sk-api-key: "]) {
  test(`maskSecrets hides the value after ${name.trim()}`, () => {
    const text = mask(`run ${name}dXNlcjpwYXNz now`);
    assert.ok(!text.includes("dXNl"), text);
    assert.match(text, /^run .* now$/);
  });
}

test("maskSecrets hides a bare token in a sentence", () => {
  for (const prefix of ["ghp_", "github_pat_", "glpat-", "npm_", "hf_", "xoxb-", "sk-", "tk_", "AIza"]) {
    // Built from parts so no scanner reads the test as a leak.
    assert.equal(mask(`I used ${prefix + "abcdefghijkl"}, then stopped`), `I used ${REDACTED}, then stopped`);
  }
});

test("maskSecrets stays fast on long near-matches", () => {
  // Quadratic matching takes seconds at this length; linear matching takes milliseconds.
  for (const unit of ["cookie:", "set-cookie:", "mysql \\\n", "_auth=", "_auth ", "MYSQL_PWD=", "sshpass -p", "sshpass -v ", "redis-cli -a ", "redis-cli -h ", "npm_config_"]) {
    const text = unit.repeat(Math.ceil(350_000 / unit.length));
    const start = performance.now();
    mask(text);
    const ms = performance.now() - start;
    assert.ok(ms < 1500, `${JSON.stringify(unit)} took ${Math.round(ms)} ms`);
  }
});

test("maskSecrets leaves text that only resembles those shapes", () => {
  for (const text of [
    "the password is required for step2", "the token is refreshed hourly", "mysql -u root -p shop", "mysql --port 3306 shop", "mkdir -parents; mysql shop",
    "Cookie: none of these are set", "the cookie: a small biscuit", "NEXT_AUTH=disabled", "CODEX_AUTH=/home/someone/.codex/auth.json", "OAUTH=1",
    "next_auth=disabled1", "this._auth=authProvider", "_auth=oauth2Client", "if (_auth == undefined) return", "MYSQL_PWD is deprecated", "MYSQL_PWD= mysql shop",
    "sshpass -p is insecure", "sshpass -f file ssh host", "redis-cli -a is insecure", "redis-cli -h db -p 6379 ping",
  ]) assert.equal(mask(text), text);
});
