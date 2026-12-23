import { useEffect, useState } from "react";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { CARD } from "@/components/a2ui/surface";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type Preview = { id: string; port: number; reason: string; status: "open" | "closed"; expiresAt: number; why?: string };
type Settings = { previews: boolean; tailnet: boolean };
type Answer<T> = { ok: true; body: T } | { ok: false; error: string };

const TAP = "max-md:h-11 max-md:px-3.5";

async function ask<T>(url: string, init: RequestInit = {}): Promise<Answer<T>> {
  try {
    const response = await fetch(url, { cache: "no-store", ...init });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, body } : { ok: false, error: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, error: "the UI server did not answer" };
  }
}

/** The view's dev server previews above the chat: each open one with its link, then the newest closed one with why it closed. */
export function PreviewLinks({ previews = [], now }: { previews?: Preview[]; now: number }) {
  const [error, setError] = useState("");
  const [closing, setClosing] = useState("");
  const open = previews.filter(item => item.status === "open");
  const closed = open.length ? undefined : previews[0];
  if (!previews.length) return null;
  const close = async (id: string) => {
    setClosing(id);
    const result = await ask(`/api/preview/${id}`, { method: "DELETE" });
    setClosing("");
    setError(result.ok ? "" : "Not closed: " + result.error);
  };
  return <section aria-label="Dev server previews" data-previews className="mx-auto mt-2 flex w-full max-w-3xl shrink-0 flex-col gap-1.5">
    {open.map(item => <div key={item.id} data-preview={item.id} className={cn(CARD, "flex items-center justify-end gap-2 py-2 max-md:flex-wrap")}>
      <div className="min-w-0 flex-1 max-md:basis-full">
        <p className="line-clamp-2">{item.reason}</p>
        <p className="text-xs text-muted-foreground">Port {item.port} · closes in {Math.max(1, Math.ceil((item.expiresAt - now) / 60_000))} min</p>
      </div>
      <Button size="sm" variant="ghost" className={TAP} disabled={closing === item.id} aria-label={`Close preview of port ${item.port}`} onClick={() => void close(item.id)}>Close</Button>
      <Button size="sm" className={TAP} asChild><a href={`/api/preview/${item.id}`} target="_blank" rel="noopener noreferrer">Open preview</a></Button>
    </div>)}
    {closed && <p data-preview={closed.id} className="px-3.5 py-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">Preview of port {closed.port} closed · {closed.why}</p>}
    {error && <p role="alert" className="px-3.5 text-sm text-destructive">{error}</p>}
  </section>;
}

/** The Settings switch for previews (GET and PUT /api/previews). */
export function PreviewsSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const take = (result: Answer<Settings>, failed: string) => {
    if (result.ok) setSettings(result.body);
    setError(result.ok ? "" : failed + result.error);
  };
  useEffect(() => {
    let alive = true;
    void ask<Settings>("/api/previews").then(result => { if (alive) take(result, "Could not load previews: "); });
    return () => { alive = false; };
  }, []);
  const change = async (previews: boolean) => {
    setBusy(true);
    take(await ask<Settings>("/api/previews", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ previews }) }), "Not saved: ");
    setBusy(false);
  };
  return <section aria-labelledby="previews-title" className="flex flex-col gap-2 border-t px-4 pt-4 pb-6 text-sm">
    <div className="flex min-h-11 items-center gap-3">
      <h3 id="previews-title" className="min-w-0 flex-1 font-medium">Dev server previews</h3>
      <Switch aria-labelledby="previews-title" aria-describedby="previews-about" checked={settings?.previews ?? false} disabled={!settings || busy} onCheckedChange={(on: boolean) => void change(on)}
        className="relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border border-muted-foreground bg-muted p-0.5 before:absolute before:-inset-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 data-[checked]:border-primary data-[checked]:bg-primary">
        <SwitchThumb className="size-4 rounded-full bg-muted-foreground transition-transform data-[checked]:translate-x-4 data-[checked]:bg-primary-foreground motion-reduce:transition-none"/>
      </Switch>
    </div>
    <p id="previews-about" className="text-xs text-muted-foreground">A session can ask to show a port it serves. Nothing opens until you tap Open preview. Each preview is reachable only over your tailnet and closes after an hour, or when its session ends.</p>
    {settings && !settings.tailnet && <p className="text-xs text-muted-foreground">This machine has no tailnet address now, so a preview cannot open.</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
