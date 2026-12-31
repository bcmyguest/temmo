import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export type Answer<T> = { ok: true; body: T } | { ok: false; error: string };

export async function ask<T>(url: string, init: RequestInit = {}): Promise<Answer<T>> {
  try {
    const response = await fetch(url, { cache: "no-store", ...init });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, body } : { ok: false, error: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, error: "the UI server did not answer" };
  }
}

/** One operator setting behind GET and PUT url. save shows the change at once, takes it back when refused, and resolves true once the server stored it. */
export function useSetting<T>(url: string) {
  const [settings, setSettings] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const take = useCallback((result: Answer<T>, failed: string) => {
    if (result.ok) setSettings(result.body);
    setError(result.ok ? "" : failed + result.error);
    return result.ok;
  }, []);
  const load = useCallback(async () => { take(await ask<T>(url), "Could not load this setting: "); }, [url, take]);
  useEffect(() => { void load(); }, [load]);
  const save = async (body: Partial<T>) => {
    const before = settings;
    setSettings(last => last && { ...last, ...body });
    setError("");
    setBusy(true);
    const saved = take(await ask<T>(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), "Not saved: ");
    if (!saved) setSettings(before);
    setBusy(false);
    return saved;
  };
  return { settings, error, busy, load, save };
}

/** A titled switch (id names its title; one shown twice on a page needs none) with what it does under it, any notes, and why the last load or save failed. folded puts what it does behind a disclosure with that summary. */
export function SettingSwitch({ id: named, title, about, folded, checked, disabled, busy, error, onChange, className, children }: { id?: string; title: string; about: string; folded?: string; checked: boolean; disabled: boolean; busy?: boolean; error: string; onChange: (on: boolean) => void; className?: string; children?: ReactNode }) {
  const unique = useId(), id = named ?? unique;
  return <section aria-labelledby={id} className={cn("flex flex-col gap-2 text-sm", className)}>
    <div className="flex min-h-11 items-center gap-3">
      <h3 id={id} className="min-w-0 flex-1 text-base font-semibold">{title}</h3>
      <Switch aria-labelledby={id} aria-describedby={id + "-about"} checked={checked} disabled={disabled} onCheckedChange={onChange}
        className="relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border border-muted-foreground bg-muted p-0.5 before:absolute before:-inset-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 data-[checked]:border-selected data-[checked]:bg-selected">
        <SwitchThumb className="size-4 rounded-full bg-muted-foreground transition-transform data-[checked]:translate-x-4 data-[checked]:bg-selected-foreground motion-reduce:transition-none"/>
      </Switch>
    </div>
    <div id={id + "-about"} className="flex flex-col gap-1 text-xs text-muted-foreground">
      {folded ? <details className="group"><summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"/>{folded}</summary><p>{about}</p></details> : <p>{about}</p>}
      {children}
    </div>
    <Saving busy={busy}/>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}

/** Says a change already on screen is still on its way to the server. */
export const Saving = ({ busy }: { busy?: boolean }) => <p role="status" className="text-xs text-muted-foreground empty:hidden">{busy ? "Saving…" : ""}</p>;
