import { useEffect, useState } from "react";
import { Input } from "@ui-sdk/react/input";

type Choices = {
  github: { repo: string; pushedAt: string; local: string | null }[];
  local: { root: string; origin: string }[];
  githubError: string | null;
};
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; choices: Choices };
type Source = { github: string } | { root: string };

const BUTTON = "inline-flex min-h-9 shrink-0 items-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11";
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/** POST /api/repos: opens one repo as a project; answers the server's status line or its error. */
export async function openRepo(source: Source, request: typeof fetch = fetch): Promise<{ ok: boolean; text: string; project?: string }> {
  try {
    const response = await request("/api/repos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(source) });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, text: body.status, project: body.project } : { ok: false, text: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, text: "the UI server did not answer" };
  }
}

/** Lists the operator's GitHub repos and the git repos under home that are not projects yet; Open registers one with its factory on. */
export function OpenRepo({ opened }: { opened: (project: string) => void }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch("/api/repos", { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (alive) setLoaded(response.ok ? { status: "ready", choices: body } : { status: "error", error: body.error || "HTTP " + response.status });
      } catch {
        if (alive) setLoaded({ status: "error", error: "the UI server did not answer" });
      }
    })();
    return () => { alive = false; };
  }, []);
  const open = async (key: string, source: Source) => {
    setBusy(key);
    setResult(null);
    const outcome = await openRepo(source);
    setBusy("");
    setResult(outcome);
    if (outcome.ok && outcome.project) opened(outcome.project);
  };
  if (loaded.status === "loading") return <p className="px-4 text-sm text-muted-foreground">Loading repos…</p>;
  if (loaded.status === "error") return <p className="px-4 text-sm text-destructive">Could not list repos: {loaded.error}</p>;
  const match = (text: string) => text.toLowerCase().includes(filter.trim().toLowerCase());
  const github = loaded.choices.github.filter((item) => match(item.repo));
  const local = loaded.choices.local.filter((item) => match(item.root));
  const row = (key: string, label: string, detail: string, source: Source) => <li key={key} className="flex min-w-0 items-center gap-2 border-b py-1.5 last:border-b-0">
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="break-all text-sm">{label}</span>
      {detail && <span className="break-all text-xs text-muted-foreground">{detail}</span>}
    </span>
    <button type="button" className={BUTTON} disabled={!!busy} aria-label={"Open " + label} onClick={() => open(key, source)}>{busy === key ? "Opening…" : "Open"}</button>
  </li>;
  return <div className="flex flex-col gap-3 px-4 pb-6">
    <p className="text-sm text-muted-foreground">Opening registers the repo as a project and turns its factory on. A GitHub repo with no clone is cloned to your home folder. The factory starts once the repo has a MISSION.md.</p>
    {result && <p role="status" className={result.ok ? "break-words text-sm" : "break-words text-sm text-destructive"}>{result.text}</p>}
    <Input aria-label="Filter repos" placeholder="Filter" value={filter} onChange={(event) => setFilter(event.target.value)}
      className="min-h-9 min-w-0 rounded-md border bg-background px-2 text-sm max-md:min-h-11"/>
    <section aria-labelledby="open-repo-github" className="flex flex-col gap-1">
      <h3 id="open-repo-github" className="text-sm font-medium">GitHub</h3>
      {loaded.choices.githubError ? <p className="text-xs text-destructive">gh could not list repos: {loaded.choices.githubError}</p>
        : !github.length ? <p className="text-xs text-muted-foreground">No GitHub repo left to open.</p>
        : <ul className="flex flex-col">{github.map((item) => row("gh:" + item.repo, item.repo,
          (item.local ? "cloned at " + item.local : "not cloned") + (item.pushedAt ? " · pushed " + day.format(new Date(item.pushedAt)) : ""), { github: item.repo }))}</ul>}
    </section>
    <section aria-labelledby="open-repo-local" className="flex flex-col gap-1">
      <h3 id="open-repo-local" className="text-sm font-medium">On this machine</h3>
      {!local.length ? <p className="text-xs text-muted-foreground">No other git repo in your home folder.</p>
        : <ul className="flex flex-col">{local.map((item) => row("dir:" + item.root, item.root, item.origin, { root: item.root }))}</ul>}
    </section>
  </div>;
}
