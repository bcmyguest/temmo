import { useState } from "react";
import { CARD } from "@/components/a2ui/surface";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ask, SettingSwitch, useSetting } from "./setting-switch";

export type Preview = { id: string; port: number; reason: string; status: "open" | "closed"; expiresAt: number; openedAt?: number; why?: string };
type Settings = { previews: boolean; tailnet: boolean };
const TAP = "max-md:h-11 max-md:px-3.5";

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
  const { settings, error, busy, save } = useSetting<Settings>("/api/previews");
  return <SettingSwitch id="previews-title" title="Dev server previews" className="px-4 py-4" checked={settings?.previews ?? false} disabled={!settings || busy} busy={busy} error={error} onChange={previews => void save({ previews })} folded="What a preview does"
    about="A session can ask to show a port it serves. Nothing opens until you tap Open preview. Each preview is reachable only over your tailnet and closes after an hour, or when its session ends.">
    {settings && !settings.tailnet && <p>This machine has no tailnet address now, so a preview cannot open.</p>}
  </SettingSwitch>;
}
