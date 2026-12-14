// Run from the deployed tree after temmo deploy restarts temmo-bus and temmo-runner. Each must answer within the deadline,
// as verify-ui.mjs does for the UI; a failure makes the deploy return to the last good tree (docs/phone-ui.md#rollback).
// Prints one line, "healthy: bus, runner" or "unhealthy: <service> (<why>), ...", and exits 0 or 1.
const { runnerRequest, runnerSocket } = await import(new URL("../lib/runner-request.ts", import.meta.url));
const { DEFAULT_URL, autoDefaults } = await import(new URL("../lib/config.ts", import.meta.url));

const DEADLINE_MS = 60_000;
const POLL_MS = 2_000;
const PROBE_MS = 3_000;
// The bus URL is the same one every surface reads: TEMMO_URL, then defaults.json (setup --port writes it), then the default.
const configured = autoDefaults()?.url;
const busUrl = (process.env.TEMMO_URL || (typeof configured === "string" && configured) || DEFAULT_URL).replace(/\/+$/, "");
const reasonOf = (error) => error?.cause?.code || error?.code || error?.message || String(error);

// The bus answers any request once it listens (an unknown path is a 404), so a status below 500 is up.
const probes = {
  bus: async () => {
    const res = await fetch(busUrl, { signal: AbortSignal.timeout(PROBE_MS) });
    return res.status < 500 ? null : `HTTP ${res.status}`;
  },
  runner: async () => {
    const res = await runnerRequest("GET", "/v1/health", undefined, { socket: runnerSocket(process.env), timeoutMs: PROBE_MS });
    return res.status === 200 ? null : `HTTP ${res.status}`;
  },
};

async function probeAll() {
  const failing = {};
  for (const [name, probe] of Object.entries(probes)) {
    try {
      const why = await probe();
      if (why) failing[name] = why;
    } catch (error) {
      failing[name] = reasonOf(error);
    }
  }
  return failing;
}

const deadline = Date.now() + DEADLINE_MS;
let failing = await probeAll();
while (Object.keys(failing).length && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  failing = await probeAll();
}
if (Object.keys(failing).length) {
  console.log(`unhealthy: ${Object.entries(failing).map(([name, why]) => `${name} (${why})`).join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`healthy: ${Object.keys(probes).join(", ")}`);
}
