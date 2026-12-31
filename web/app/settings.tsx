import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { ChoiceList } from "@/components/ui/choice-list";
import { Saving, useSetting } from "./setting-switch";

/** The fallbacks from defaults.json, in the order they are tried, and any entry in the file that is not a harness or harness:model. */
export type FallbacksView = { file: string; fallbacks: string[]; problems: string[] };
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; view: FallbacksView };
export type FallbacksSave = { ok: true; view: FallbacksView; backup: string | null } | { ok: false; error: string };

/** The list with the row at index swapped with its neighbour: -1 moves it up, 1 moves it down. A move past an end gives the list back. */
export function moveItem(list: string[], index: number, direction: -1 | 1): string[] {
  const to = index + direction;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** PUT /api/fallbacks with the whole list; a refusal comes back with the server's message. */
export async function saveFallbacks(fallbacks: string[], request: typeof fetch = fetch): Promise<FallbacksSave> {
  try {
    const response = await request("/api/fallbacks", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ fallbacks }) });
    const body = await response.json().catch(() => ({}));
    if (response.ok) return { ok: true, view: body, backup: body.backup ?? null };
    return { ok: false, error: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, error: "the UI server did not answer" };
  }
}

/** The Settings page's fallback list: loads GET /api/fallbacks, then saves each change as the whole list. */
export function FallbacksSettings() {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch("/api/fallbacks", { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (!alive) return;
        setLoaded(response.ok ? { status: "ready", view: body } : { status: "error", error: body.error || "HTTP " + response.status });
      } catch {
        if (alive) setLoaded({ status: "error", error: "the UI server did not answer" });
      }
    })();
    return () => { alive = false; };
  }, []);
  const change = async (next: string[], done: string) => {
    if (loaded.status !== "ready") return;
    setBusy(true);
    const result = await saveFallbacks(next);
    setBusy(false);
    if (result.ok) {
      setLoaded({ status: "ready", view: result.view });
      setNotice(result.backup ? `${done} The previous file is at ${result.backup}.` : done);
    } else {
      setNotice("Not saved: " + result.error);
    }
  };
  const list = loaded.status === "ready" ? loaded.view.fallbacks : [];
  return <FallbacksBody
    loaded={loaded}
    notice={notice}
    busy={busy}
    move={(index, direction) => void change(moveItem(list, index, direction), "Order saved.")}
    remove={(index) => void change(list.filter((_, at) => at !== index), "Removed.")}
    add={(label) => void change([...list, label], "Added.")}
  />;
}

const cn = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");
const STEP = "grid size-9 shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:size-11";
const INPUT = "min-h-9 min-w-0 rounded-md border bg-background px-2 text-sm max-md:min-h-11";

/** The fallback list, each row with move up, move down and remove, and a field to add a label. Every control is a button or field, so the order is set from the keyboard. */
export function FallbacksBody({ loaded, notice, busy = false, move, remove, add }: {
  loaded: Loaded; notice?: string | null; busy?: boolean;
  move?: (index: number, direction: -1 | 1) => void; remove?: (index: number) => void; add?: (label: string) => void;
}) {
  if (loaded.status === "loading") return <p data-loading="" className="px-4 pb-6 text-sm text-muted-foreground">Loading fallbacks…</p>;
  if (loaded.status === "error") return <p className="px-4 pb-6 text-sm text-destructive">Could not load fallbacks: {loaded.error}</p>;
  const { view } = loaded;
  return <div className="flex flex-col gap-3 px-4 pb-6">
    {notice && <p role="status" className="break-words text-sm">{notice}</p>}
    <p className="break-words text-xs text-muted-foreground">Tried in this order by every team that sets no fallbacks of its own, and saved to {view.file}.</p>
    {view.problems.length > 0 && <section aria-label="Problems in defaults.json" className="flex flex-col gap-1 text-sm text-destructive">
      <p>defaults.json has entries that are not a harness or harness:model:</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5">{view.problems.map((line) => <li key={line} className="break-words">{line}</li>)}</ul>
    </section>}
    {view.fallbacks.length
      ? <ol className="flex flex-col">{view.fallbacks.map((label, index) => <li key={index + ":" + label} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b py-2 last:border-b-0">
          <span className="tabular-nums text-muted-foreground">{index + 1}.</span>
          <span className="min-w-0 flex-1 break-words font-mono text-sm">{label}</span>
          <Button type="button" aria-label={`Move ${label} up`} disabled={busy || index === 0} onClick={() => move?.(index, -1)} className={STEP}><ArrowUp aria-hidden className="size-3.5"/></Button>
          <Button type="button" aria-label={`Move ${label} down`} disabled={busy || index === view.fallbacks.length - 1} onClick={() => move?.(index, 1)} className={STEP}><ArrowDown aria-hidden className="size-3.5"/></Button>
          <Button type="button" aria-label={`Remove ${label}`} disabled={busy} onClick={() => remove?.(index)} className={STEP}><X aria-hidden className="size-3.5"/></Button>
        </li>)}</ol>
      : <p className="text-sm text-muted-foreground">{"No fallbacks are set. Each team's own fallbacks apply."}</p>}
    <AddFallback busy={busy} add={add}/>
  </div>;
}

function AddFallback({ busy, add }: { busy: boolean; add?: (label: string) => void }) {
  const [label, setLabel] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = label.trim();
    if (!next || !add) return;
    add(next);
    setLabel("");
  };
  return <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
    <Input aria-label="Add a harness or harness:model" placeholder="harness or harness:model" value={label} disabled={busy}
      onChange={(event: ChangeEvent<HTMLInputElement>) => setLabel(event.target.value)} className={cn(INPUT, "flex-1 font-mono")}/>
    <Button type="submit" disabled={busy || !label.trim()} className="inline-flex min-h-9 items-center rounded-md border px-3 text-sm hover:bg-accent disabled:opacity-50 max-md:min-h-11">Add</Button>
  </form>;
}

type LimitActionSettings = { limitAction: "replace" | "wait" };
const LIMIT_ACTIONS: { action: "replace" | "wait"; label: string; description: string }[] = [
  { action: "replace", label: "Start a replacement", description: "The configured fallback starts right away." },
  { action: "wait", label: "Wait for the reset", description: "Each session continues by itself when the limit resets; a limit whose reset is unknown still starts a replacement." },
];

/** What a usage limit does when it hits, in Settings beside the fallback order (GET and PUT /api/limit-action). */
export function LimitActionSetting({ className }: { className?: string }) {
  const { settings, error, busy, save } = useSetting<LimitActionSettings>("/api/limit-action");
  const current = settings?.limitAction === "wait" ? "wait" : "replace";
  const chosen = LIMIT_ACTIONS.find((option) => option.action === current)?.label ?? LIMIT_ACTIONS[0].label;
  return <section aria-label="When a usage limit hits" className={cn("flex flex-col gap-2", className)}>
    <ChoiceList question="When a usage limit hits" options={LIMIT_ACTIONS} value={[chosen]} disabled={busy || settings === null}
      onValueChange={(next) => { const picked = LIMIT_ACTIONS.find((option) => option.label === next[0]); if (picked) void save({ limitAction: picked.action }); }}/>
    <Saving busy={busy}/>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </section>;
}
