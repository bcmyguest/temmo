"use client";
// The one Create PR button, in a thread's Diff tab and under the choice of a comparison. Once the thread has a pull request it links to that one.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Thread } from "@/lib/thread-groups";
import { api } from "./chat-api";

const LINK = "inline-flex items-center break-all underline underline-offset-4 hover:no-underline max-md:min-h-11";

const stateText = (state?: string) => (state === "merged" ? "is merged" : state === "draft" ? "is a draft" : "is open");

/** The pull request that stands for the thread: one still under way, else the newest merged. A closed one leaves the button. */
export const standing = (prs: Thread["prs"] = []) => prs.findLast(pr => pr.state === "open" || pr.state === "draft") ?? prs.findLast(pr => pr.state === "merged");

/** Opens the thread's branch as a ready-for-review PR into main. */
export function CreatePr({ project, thread }: { project: string; thread: Thread }) {
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<{ status: string; url: string } | null>(null);
  const [error, setError] = useState("");
  const pr = standing(thread.prs);
  if (pr) {
    const text = `PR ${pr.number ? "#" + pr.number + " " : ""}${stateText(pr.state)}`;
    return <p data-thread-pr={pr.state} className="text-sm">{pr.url ? <a href={pr.url} target="_blank" rel="noreferrer noopener" className={LINK}>{text}</a> : text}</p>;
  }
  if (!thread.branch) return null;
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
      ? <a href={opened.url} target="_blank" rel="noreferrer noopener" className={LINK}>{opened.status}: {opened.url}</a>
      : <Button type="button" variant="outline" className="max-md:min-h-11" disabled={busy} onClick={create}>{busy ? "Opening PR…" : "Create PR"}</Button>}
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
  </div>;
}
