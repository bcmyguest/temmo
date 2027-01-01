// Requests that outlast a Temmo restart: an update takes the server away for some seconds, and the proxy before it answers 502.

// oxlint-disable-next-line typescript/no-explicit-any -- each route answers its own JSON
type Json = any;
export type Reply = { ok: true; body: Json } | { ok: false; error: string };

const WAIT_MS = 20_000;
const RETRY_MS = 1_500;
const GATEWAY = [502, 503, 504];

/**
 * Sends one request and words its failure. With `waiting`, a request that Temmo did not answer is sent again for about
 * 20 s, and `waiting` is called before each repeat: give it only for requests that are safe to repeat.
 */
export async function askServer(url: string, init: RequestInit = {}, { request = fetch, waiting, waitMs = WAIT_MS, retryMs = RETRY_MS }: {
  request?: typeof fetch; waiting?: () => void; waitMs?: number; retryMs?: number } = {}): Promise<Reply> {
  const until = Date.now() + waitMs;
  for (;;) {
    const response = await request(url, init).catch(() => null);
    const body = await response?.json().catch(() => null) ?? {};
    if (response?.ok) return { ok: true, body };
    // A 502 or 503 with an error in it is Temmo's own answer.
    if (response && (body.error || !GATEWAY.includes(response.status))) return { ok: false, error: body.error || `Temmo refused the request (${response.status})` };
    if (!waiting || Date.now() + retryMs > until) return { ok: false, error: "Temmo is not answering. Try again in a moment." };
    waiting();
    await new Promise(resolve => setTimeout(resolve, retryMs));
  }
}
