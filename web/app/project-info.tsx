import { useEffect, useState } from "react";
import { Input } from "@ui-sdk/react/input";

type Info = { id: string; name: string; root?: string; remote?: string; branch?: string; hosted?: true };
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; info: Info };

const NAME_MAX = 60;
const SAVE = "inline-flex min-h-9 shrink-0 items-center justify-center rounded-md bg-primary px-3 text-sm text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11";
const FIELD = "min-h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm max-md:min-h-11 max-md:text-base";

async function ask(project: string, name?: string): Promise<Loaded> {
  try {
    const response = name === undefined
      ? await fetch("/api/project-info?project=" + encodeURIComponent(project), { cache: "no-store" })
      : await fetch("/api/project-info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, name }) });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { status: "ready", info: body } : { status: "error", error: body.error || "HTTP " + response.status };
  } catch {
    return { status: "error", error: "the UI server did not answer" };
  }
}

function Row({ label, value, missing }: { label: string; value?: string; missing: string }) {
  return <div className="flex min-w-0 flex-col gap-0.5">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className={value ? "break-all font-mono text-sm" : "text-sm text-muted-foreground"}>{value || missing}</dd>
  </div>;
}

/** A project's display name, id, clone path, remote and default branch; only the name can change. */
export function ProjectInfo({ project }: { project: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let alive = true;
    void ask(project).then(next => {
      if (!alive) return;
      setLoaded(next);
      if (next.status === "ready") setName(next.info.name);
    });
    return () => { alive = false; };
  }, [project]);
  if (loaded.status === "loading") return <p role="status" className="px-4 pb-6 text-sm text-muted-foreground">Reading the project…</p>;
  if (loaded.status === "error") return <p role="alert" className="px-4 pb-6 text-sm text-destructive">Could not read the project: {loaded.error}</p>;
  const { info } = loaded;
  const submit = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    setBusy(true);
    setNote("");
    setFailure("");
    const next = await ask(project, name);
    setBusy(false);
    if (next.status === "error") { setFailure(next.error); return; }
    if (next.status !== "ready") return;
    setLoaded(next);
    setName(next.info.name);
    setNote(next.info.name ? "Name saved" : "Name reset to the id");
  };
  return <div className="flex flex-col gap-5 px-4 pb-6">
    {!info.hosted && <form onSubmit={submit} className="flex flex-col gap-1.5">
      <label htmlFor="project-display-name" className="text-sm font-medium">Display name</label>
      <div className="flex min-w-0 gap-2">
        <Input id="project-display-name" value={name} placeholder={info.id} maxLength={NAME_MAX} autoComplete="off" aria-describedby="project-display-name-help"
          onChange={(event: { currentTarget: { value: string } }) => { setName(event.currentTarget.value); setNote(""); }} className={FIELD}/>
        <button type="submit" disabled={busy || name.trim() === info.name} className={SAVE}>Save</button>
      </div>
      <p id="project-display-name-help" className="text-xs text-muted-foreground">A label for you, shown on this sheet. Everywhere else shows the id. Leave it empty to use the id.</p>
      <p role="status" className="text-xs text-muted-foreground empty:hidden">{note}</p>
      {failure && <p role="alert" className="text-sm text-destructive">Could not save the name: {failure}</p>}
    </form>}
    <dl className="flex flex-col gap-3">
      <Row label="Project id" value={info.id} missing=""/>
      {!info.hosted && <>
        <Row label="Clone" value={info.root} missing="Not found on this machine"/>
        <Row label="Remote" value={info.remote} missing="No origin remote to show"/>
        <Row label="Default branch" value={info.branch} missing="Not recorded in this clone"/>
      </>}
    </dl>
    {info.hosted && <p className="text-sm text-muted-foreground">The name and the clone are managed on the host machine.</p>}
  </div>;
}
