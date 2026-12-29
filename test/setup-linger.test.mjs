import assert from "node:assert/strict";
import { test, after } from "node:test";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

function harness(bins, loginctl) {
  const home = tempDir({ after }, "temmo-setup-linger-");
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "loginctl") return loginctl;
    return { code: 0, stdout: "", stderr: "" };
  };
  const which = (bin) => (bins.includes(bin) ? `/bin/${bin}` : "");
  let text = "";
  const out = { write: (s) => { text += s; } };
  return { home, calls, opts: { env: { HOME: home, PATH: "/bin" }, home, out, run, which }, text: () => text };
}

test("with lingering off, setup prints the note and the loginctl enable-linger command", async () => {
  const h = harness(["systemctl", "loginctl"], { code: 0, stdout: "Linger=no\n", stderr: "" });
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.ok(h.calls.some((c) => c.startsWith("loginctl show-user ") && c.includes("--property=Linger")), "lingering is checked with loginctl");
  assert.match(h.text(), /loginctl enable-linger/);
  assert.match(h.text(), /log out/);
});

test("with lingering on, setup prints nothing extra", async () => {
  const h = harness(["systemctl", "loginctl"], { code: 0, stdout: "Linger=yes\n", stderr: "" });
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.doesNotMatch(h.text(), /enable-linger/);
  assert.doesNotMatch(h.text(), /log out/);
});

test("with loginctl missing, setup still succeeds and prints the note", async () => {
  const h = harness(["systemctl"]);
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.ok(!h.calls.some((c) => c.startsWith("loginctl")), "loginctl is not run when missing");
  assert.match(h.text(), /loginctl enable-linger/);
});

test("with loginctl failing, setup still succeeds and prints the note", async () => {
  const h = harness(["systemctl", "loginctl"], { code: 1, stdout: "", stderr: "Unknown user\n" });
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.match(h.text(), /loginctl enable-linger/);
});

test("without systemd no lingering note is printed", async () => {
  const h = harness([]);
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.doesNotMatch(h.text(), /enable-linger/);
});
