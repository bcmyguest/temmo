"use client";
// A search result opened in its chat: the stored messages around it stand in for the live window until Show latest.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "./chat-api";
import { clock } from "./chat-shared";

const NONE = [];

/** The entries around the message a selection names in `at`, or the reason they did not load. */
export function useFound({ at = "", thread = "", session = "" }, project) {
  const key = at && [project, thread, session, at].join(" ");
  const [found, setFound] = useState({ key: "", entries: NONE, error: "" });
  useEffect(() => {
    if (!key || !project) return;
    let live = true;
    const show = next => { if (live) setFound({ key, entries: NONE, error: "", ...next }); };
    api("around", { project, thread, session, at }).then(result => show({ entries: result.messages.map(message => ({ message })) }), error => show({ error: error.message }));
    return () => { live = false; };
  }, [key, project, thread, session, at]);
  return found.key === key ? found : { key: "", entries: NONE, error: "" };
}

/** Scrolls the chat to the found message and moves focus there, so a screen reader starts at it. */
export function showFound(stick, row) {
  // Leaving the bottom lock first keeps use-stick-to-bottom from pulling the list down again.
  stick?.stopScroll();
  row.scrollIntoView({ block: "center" });
  row.focus({ preventScroll: true });
}

export function FoundBanner({ found, at, latest }) {
  const time = found.entries.find(entry => entry.message.id === at)?.message.time;
  return <div data-found-banner className="mx-auto mt-2 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
    <span role={found.error ? "alert" : "status"} className="min-w-0 flex-1">{found.error || (time ? "Search result · messages around " + clock.format(time * 1000) : "Loading the message…")}</span>
    <Button size="sm" variant="outline" className="max-md:min-h-11" onClick={latest}>Show latest</Button>
  </div>;
}
