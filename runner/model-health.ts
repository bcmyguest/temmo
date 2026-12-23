// Tells a silent agent from a silent local model: one short test prompt to the model server on this host.
import { hostOpencodeConfig } from "./adapters/opencode-sandbox.ts";

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;
export const MODEL_PROBE_MS = 60_000;
/** How long a turn on a loopback model is silent before its server is probed. */
export const MODEL_FIRST_PROBE_MS = 180_000;

/** The chat endpoint of a provider/model an OpenCode session runs on this host; null for a hosted or unknown one, which is never called. */
export function localModel(env: NodeJS.ProcessEnv, harness: string, model?: string): { url: string; model: string; key?: string } | null {
  const slash = model?.indexOf("/") ?? -1;
  if (harness !== "opencode" || !model || slash < 1) return null;
  const options = hostOpencodeConfig(env)?.provider?.[model.slice(0, slash)]?.options;
  try {
    const base = new URL(options.baseURL);
    if (!LOOPBACK.test(base.hostname)) return null;
    const key = typeof options.apiKey === "string" && !options.apiKey.includes("{") ? options.apiKey : undefined;
    return { url: base.href.replace(/\/$/, "") + "/chat/completions", model: model.slice(slash + 1), ...(key ? { key } : {}) };
  } catch {
    return null;
  }
}

/** Starts the problem of a model that ran out of time: a server with one slot is silent while it works on the turn itself. */
export const NO_ANSWER = "did not answer a test prompt within";

/** Why the model did not answer a one-token prompt, or null when it did. */
export async function modelProblem({ url, model, key }: { url: string; model: string; key?: string }, timeoutMs = MODEL_PROBE_MS): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
    });
    await response.arrayBuffer();
    return response.ok ? null : `returned HTTP ${response.status} to a test prompt`;
  } catch (error) {
    return (error as Error).name === "TimeoutError"
      ? `${NO_ANSWER} ${Math.round(timeoutMs / 1000)} s` : "refused the connection";
  }
}
