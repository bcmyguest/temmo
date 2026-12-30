// The secret shapes that still slipped through maskSecrets, and the ordinary text beside them that must stay unmasked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskSecrets, REDACTED } from "../lib/redact.ts";

const mask = (text) => maskSecrets(text, []);

// Made-up values, built from parts so no scanner reads the test as a leak.
const STRIPE_LIVE = "sk_live_" + "51AbCdEfGhIjKlMnOpQrStUv";
const STRIPE_TEST = "sk_test_" + "51WxYz0987654321AbCdEfGh";
const RESTRICTED = "rk_live_" + "51QrStUvWxYz0987654321";
const WEBHOOK_SIGNING = "whsec_" + "4eC39HqLyjWDarjtT1zdp7dcXy";
const TELEGRAM = "123456789:" + "AAF3bZ4cv6nMm9XkzQ2wLpN8rT1sUvWxY";
const GOOGLE_OAUTH = "ya29." + "a0AfH6SMCxExampleTokenValue";
const PGP_BLOCK = "-----BEGIN PGP PRIVATE KEY BLOCK-----\n" + "xcMGBFYJgw8BCgKcAlpiGO9md1i4dV4YzqK8\n-----END PGP PRIVATE KEY BLOCK-----";
const SENDGRID = "SG." + "xxxxxxxxxxxxxxxxxxxx" + "." + "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy";
const DISCORD_WEBHOOK = "https://discord.com/api/webhooks/" + "123456789012345678" + "/" + "abcdefABCDEF1234567890xyz";
const SLACK_WEBHOOK = "https://hooks.slack.com/services/" + "T01234567" + "/" + "B01234567" + "/" + "XXXXXXXXXXXXXXXXXXXX";
const AZURE = "DefaultEndpointsProtocol=https;AccountName=mystore;AccountKey=" + "abc123def456abc123def456" + "==;";
const DOCKER_LOGIN = "docker login -u bot -p " + "hunter2pass123" + " ghcr.io";
const FCM_LEGACY = "AAAA" + "AaaaaaaBbbbbbbb" + ":APA91b" + "Hccccccccdddddddd";

test("maskSecrets hides the provider prefixes that slipped through", () => {
  for (const [name, text, secret] of [
    ["a Stripe live key", `use ${STRIPE_LIVE} now`, STRIPE_LIVE],
    ["a Stripe test key", `use ${STRIPE_TEST} now`, STRIPE_TEST],
    ["a Stripe restricted key", `use ${RESTRICTED} now`, RESTRICTED],
    ["a webhook signing secret", `use ${WEBHOOK_SIGNING} now`, WEBHOOK_SIGNING],
    ["a telegram bot token", `bot is ${TELEGRAM} done`, TELEGRAM],
    ["a telegram bot token in its api url", `https://api.telegram.org/bot${TELEGRAM}/getUpdates`, TELEGRAM],
    ["a google oauth token", `token ${GOOGLE_OAUTH} here`, GOOGLE_OAUTH],
    ["a sendgrid key", `key ${SENDGRID} here`, SENDGRID],
    ["a legacy firebase key", `key ${FCM_LEGACY} here`, FCM_LEGACY],
  ]) {
    const out = mask(text);
    assert.ok(!out.includes(secret), `${name} leaked: ${out}`);
    assert.ok(out.includes(REDACTED), `${name} not masked: ${out}`);
  }
});

test("maskSecrets hides the structured shapes that slipped through", () => {
  const pgp = mask(`key material:\n${PGP_BLOCK}\nthanks`);
  assert.ok(!pgp.includes("xcMGBFYJ"), pgp);
  assert.equal(pgp, `key material:\n${REDACTED}\nthanks`);

  assert.equal(mask(`hook ${DISCORD_WEBHOOK} here`), `hook ${REDACTED} here`);
  assert.equal(mask(`hook ${SLACK_WEBHOOK} here`), `hook ${REDACTED} here`);

  assert.equal(
    mask(AZURE),
    "DefaultEndpointsProtocol=https;AccountName=mystore;AccountKey=" + REDACTED + ";",
  );

  assert.equal(mask(DOCKER_LOGIN), "docker login -u bot -p " + REDACTED + " ghcr.io");
});

test("maskSecrets leaves the ordinary text the review flagged alone", () => {
  for (const text of [
    "ssh://git@github.com/temmo/temmo.git",
    "git clone ssh://git@gitlab.com/group/project.git",
    "remote is ssh://git@server:/srv/git/repo.git",
    "https://git@github.com/private/repo.git",
  ]) assert.equal(mask(text), text);
});

test("maskSecrets still hides what it already hid", () => {
  assert.equal(mask("https://user:pass@internal.host:8080/path"), `https://${REDACTED}@internal.host:8080/path`);
  assert.equal(mask("redis://:myredispw@cache.example.com:6379/0"), `redis://${REDACTED}@cache.example.com:6379/0`);
  assert.equal(mask("postgres://user:hunter2password@db.example.com:5432/app"), `postgres://${REDACTED}@db.example.com:5432/app`);
  // A digit-free base64 value still counts after a credential name.
  const base64 = "npm_config_password=" + "dXNlcjpwYXNz" + " now";
  assert.ok(!mask(base64).includes("dXNl"), base64);
  // The stdin flag carries no value on the command line.
  assert.equal(mask("docker login -u bot --password-stdin ghcr.io"), "docker login -u bot --password-stdin ghcr.io");
});

test("a secret made of lowercase letters alone stays masked", () => {
  for (const [text, secret] of [
    ["DB_PASSWORD=" + "correcthorsebattery", "correcthorsebattery"],
    ["https://" + "abcdefabcdefabcdef" + "@git.example.com/a.git", "abcdefabcdefabcdef"],
  ]) assert.ok(!mask(text).includes(secret), text);
});

test("the legacy firebase row stays linear on long text", () => {
  const started = performance.now();
  mask("AAAA-".repeat(70_000));
  assert.ok(performance.now() - started < 2000);
});
