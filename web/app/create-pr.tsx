"use client";
// The one Create PR button, in a thread's Diff tab and under the choice of a comparison.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Thread } from "@/lib/thread-groups";
import { api } from "./chat-api";

/** Opens the thread's branch as a ready-for-review PR into main; hidden when the thread already has an open PR. */
export function CreatePr({ project, thread }: { project: string; thread: Thread }) {
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<{ status: string; url: string } | null>(null);
  const [error, setError] = useState("");
  if (!thread.branch || thread.prs?.some(pr => pr.state === "open" || pr.state === "draft")) return null;
  async function create() {
    setBusy(true);
    setError("");
    try {
      const body = await api("create-pr", { project, thread: thread.id });
      setOpened({ status: body.status, url: body.url });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {opened
      ? <a href={opened.url} target="_blank" rel="noreferrer noopener" className="break-all underline">{opened.status}: {opened.url}</a>
      : <Button type="button" variant="outline" className="max-md:min-h-11" disabled={busy} onClick={create}>{busy ? "Opening PR…" : "Create PR"}</Button>}
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
  </div>;
}
