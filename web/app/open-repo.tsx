import { useEffect, useRef, useState } from "react";
import { Input } from "@ui-sdk/react/input";
import { CommandLine } from "./command-line";

type Choices = {
  github: { repo: string; pushedAt: string; local: string | null; mission: boolean | null }[];
  local: { root: string; origin: string; committedAt: string; mission: boolean }[];
  githubError: string | null;
  /** When GitHub gave this list, on one shown while it is asked again; 0 when it has not answered yet. */
  asOf?: number;
  home: string;
};
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; choices: Choices };
type Source = { github: string } | { root: string };
type Repo = { key: string; name: string; detail: string; at: number; source: Source; mission: boolean | null; clones: string };

const BUTTON = "inline-flex min-h-9 shrink-0 items-center justify-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";
const FIELD = "w-full min-w-0 rounded-md border bg-background px-3 text-sm max-md:text-base";
// What lib/open-repo.ts answers when the gh command does not exist.
const GH_MISSING = "gh is not installed";
const FACTORY = "agents start on it by themselves within 10 minutes: they plan, write code and open pull requests. Temmo calls this the factory.";
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/** POST /api/repos: opens one repo as a project; answers the server's status line or its error. */
export async function openRepo(source: Source & { mission?: string }, request: typeof fetch = fetch): Promise<{ ok: boolean; text: string; project?: string }> {
  try {
    const response = await request("/api/repos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(source) });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, text: body.status, project: body.project } : { ok: false, text: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, text: "the UI server did not answer" };
  }
}

/** One list of GitHub and local repos, most recently changed first; a GitHub repo with a clone appears once. */
export function repoList(choices: Choices): Repo[] {
  const short = (root: string) => choices.home && root.startsWith(choices.home + "/") ? "~" + root.slice(choices.home.length) : root;
  const when = (iso: string, verb: string) => iso && !Number.isNaN(Date.parse(iso)) ? verb + " " + day.format(new Date(iso)) : "";
  const github = choices.github.map((item): Repo => ({
    key: "gh:" + item.repo, name: item.repo.split("/")[1], at: Date.parse(item.pushedAt) || 0, source: { github: item.repo }, mission: item.mission,
    detail: [item.repo, item.local ? short(item.local) : "", when(item.pushedAt, "pushed")].filter(Boolean).join(" · "),
    clones: item.local ? "" : "~/" + item.repo.split("/")[1],
  }));
  const local = choices.local.map((item): Repo => ({
    key: "dir:" + item.root, name: item.root.split("/").at(-1) || item.root, at: Date.parse(item.committedAt) || 0, source: { root: item.root }, mission: item.mission,
    detail: [short(item.root), item.origin ? "" : "no remote", when(item.committedAt, "committed")].filter(Boolean).join(" · "), clones: "",
  }));
  return [...github, ...local].sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
}

/** A folder as typed: ~ and a relative path start at the home folder. */
export function typedFolder(text: string, home: string): string {
  const path = text.trim().replace(/(?<=.)\/+$/, "");
  return path === "~" ? home : path.startsWith("~/") ? home + path.slice(1) : path.startsWith("/") ? path : home + "/" + path;
}

/** Why GitHub's repos are not in the list, and the step that adds them. */
function GithubProblem({ error }: { error: string }) {
  const missing = error === GH_MISSING;
  if (!missing && !/auth|GH_TOKEN|logged in/i.test(error)) return <p className="text-sm text-destructive [overflow-wrap:anywhere]">Your GitHub repos are not listed: {error}</p>;
  return <section aria-label="GitHub repos" className="flex flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
    {missing ? <p>Your GitHub repos are not listed, because GitHub’s command-line tool, gh, is not installed on the computer that runs Temmo. <a href="https://cli.github.com" target="_blank" rel="noreferrer" className="underline underline-offset-2">Install gh</a>, sign in with this command, then open this list again:</p>
      : <p>Your GitHub repos are not listed, because gh, GitHub’s command-line tool, is not signed in. Run this on the computer that runs Temmo, then open this list again:</p>}
    <CommandLine text="gh auth login"/>
  </section>;
}

/** Opens a repo the list does not show: the server takes the top folder of any git repo in the home folder. */
function FolderField({ home, pick }: { home: string; pick: (repo: Repo) => void }) {
  const [folder, setFolder] = useState("");
  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const root = typedFolder(folder, home);
    pick({ key: "dir:" + root, name: root.split("/").at(-1) || root, detail: root, at: 0, source: { root }, mission: null, clones: "" });
  };
  return <form onSubmit={submit} className="flex flex-col gap-1.5">
    <label htmlFor="open-repo-folder" className="text-sm font-medium">Or type the folder of a git repo</label>
    <div className="flex gap-2">
      <Input id="open-repo-folder" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="~/code/my-repo" value={folder} onChange={(event) => setFolder(event.target.value)}
        aria-describedby="open-repo-folder-help" className={FIELD + " min-h-11"}/>
      <button type="submit" disabled={!folder.trim()} className={BUTTON + " min-h-11 border"}>Next</button>
    </div>
    <p id="open-repo-folder-help" className="text-xs text-muted-foreground">It must be in the home folder of the computer that runs Temmo.</p>
  </form>;
}

/** Search or type a folder, say what to build: registers the repo as a project with its factory on and opens it. */
export function OpenRepo({ opened }: { opened: (project: string) => void }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Repo | null>(null);
  const [mission, setMission] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let alive = true;
    void fetch("/api/repos?held=1", { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null)
      .then(last => { if (alive && last) setLoaded(now => now.status === "loading" ? { status: "ready", choices: last } : now); });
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
  useEffect(() => { (picked ? heading : search).current?.focus({ preventScroll: true }); }, [picked]);
  if (loaded.status === "loading") return <p role="status" className="px-4 pb-6 text-sm text-muted-foreground">Listing your GitHub and local repos…</p>;
  if (loaded.status === "error") return <p role="alert" className="px-4 pb-6 text-sm text-destructive">Could not list repos: {loaded.error}</p>;

  if (picked) {
    const starts = Boolean(mission.trim()) || picked.mission === true;
    const submit = async (event: { preventDefault: () => void }) => {
      event.preventDefault();
      setBusy(true);
      setFailure("");
      const outcome = await openRepo({ ...picked.source, ...(mission.trim() ? { mission } : {}) });
      setBusy(false);
      if (outcome.ok && outcome.project) opened(outcome.project);
      else setFailure(outcome.text);
    };
    return <form onSubmit={submit} className="flex flex-col gap-4 px-4 pb-6">
      <button type="button" className={BUTTON + " -ml-3 self-start text-muted-foreground"} disabled={busy} onClick={() => { setPicked(null); setFailure(""); }}>Back to the list</button>
      <div className="flex flex-col gap-1">
        <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">{picked.name}</h3>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{picked.clones ? "Clones to " + picked.clones + " · " + picked.detail : picked.detail}</p>
      </div>
      {picked.mission === true
        ? <p className="text-sm">Its MISSION.md says what to build, so {FACTORY}</p>
        : <div className="flex flex-col gap-2">
          <label htmlFor="open-repo-mission" className="text-sm font-medium">What should the factory build?</label>
          <textarea id="open-repo-mission" rows={5} maxLength={4000} value={mission} disabled={busy} onChange={(event) => setMission(event.target.value)}
            className={FIELD + " min-h-32 py-2 leading-relaxed"} aria-describedby="open-repo-mission-help"/>
          <p id="open-repo-mission-help" className="text-xs text-muted-foreground">
            Once you say what to build, {FACTORY} Your text is saved as MISSION.md. {picked.mission === null ? "If the repo already has one, that one is used." : "Leave it empty and no agent starts."}
          </p>
        </div>}
      <button type="submit" disabled={busy} className={BUTTON + " " + SOLID + " min-h-11 w-full"}>
        {busy ? (picked.clones ? "Cloning…" : "Opening…") : starts ? "Open and start the factory" : "Open the project"}
      </button>
      {failure && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{failure}</p>}
    </form>;
  }

  const { asOf, githubError } = loaded.choices;
  const all = repoList(loaded.choices);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((repo) => words.every((word) => (repo.name + " " + repo.detail).toLowerCase().includes(word)));
  return <div className="flex flex-col gap-3 px-4 pb-6">
    {(all.length > 0 || asOf !== undefined) && <div className="flex flex-col gap-1.5">
      <label htmlFor="open-repo-search" className="text-sm font-medium">Search {all.length} repos</label>
      <Input id="open-repo-search" ref={search} type="search" autoComplete="off" spellCheck={false} value={query} onChange={(event) => setQuery(event.target.value)}
        className={FIELD + " min-h-11"}/>
    </div>}
    {asOf !== undefined && <p role="status" className="text-sm text-muted-foreground">{asOf ? "Asking GitHub again. Its repos are from " + clock.format(asOf) + "." : "Asking GitHub for your repos…"}</p>}
    {!all.length && asOf === undefined ? <p className="text-sm text-muted-foreground">{githubError ? "No git repo to open is directly in your home folder." : "Every repo on GitHub and in your home folder is already a project."}</p>
      : !shown.length && all.length ? <p role="status" className="text-sm text-muted-foreground">No repo matches “{query.trim()}”.</p>
      : <ul className="-mx-2 flex flex-col">{shown.map((repo) => <li key={repo.key}>
        <button type="button" onClick={() => setPicked(repo)} aria-label={"Open " + repo.name + ", " + repo.detail}
          className="flex min-h-14 w-full min-w-0 flex-col justify-center gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent active:bg-accent focus-visible:outline-2">
          <span className="text-sm font-medium [overflow-wrap:anywhere]">{repo.name}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{repo.detail}{repo.mission ? " · has MISSION.md" : ""}</span>
        </button>
      </li>)}</ul>}
    <FolderField home={loaded.choices.home} pick={setPicked}/>
    {githubError && <GithubProblem error={githubError}/>}
  </div>;
}
