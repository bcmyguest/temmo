"use client";
// Screens that load apart from the start, each drawn like a plain component once its script is here.
import { type ComponentType, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { loadPart, partOf, type Part, type Parts } from "./screen-loads";

const NOTE = "flex min-h-11 flex-wrap items-center justify-center gap-3 px-3 py-4 text-sm text-muted-foreground";

/** A part's module once it is loaded, and whether loading failed. */
export function usePart<P extends Part>(part: P, wanted = true) {
  const [found, setFound] = useState(() => partOf(part));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (found || !wanted) return;
    let live = true;
    loadPart(part).then(next => { if (live) setFound(next); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [part, found, wanted]);
  return { found: found ?? partOf(part), failed };
}

/** What stands in for a part that is still loading, or did not load. */
export function PartNote({ failed, text = "Loading…", className }: { failed: boolean; text?: string; className?: string }) {
  if (!failed) return <p role="status" className={cn(NOTE, className)}>{text}</p>;
  return <div role="alert" className={cn(NOTE, className)}>This part of the app did not load.
    <Button size="sm" variant="outline" className="max-md:min-h-11" onClick={() => location.reload()}>Reload</Button></div>;
}

function later<P extends Part, Props extends object>(part: P, pick: (parts: Parts[P]) => ComponentType<Props>) {
  return function Later(props: Props) {
    const { found, failed } = usePart(part);
    if (!found) return <PartNote failed={failed}/>;
    const Screen = pick(found);
    return <Screen {...props}/>;
  };
}

export const TaskBoard = later("tasks", part => part.TaskBoard);
export const TaskQuestionCard = later("tasks", part => part.TaskQuestionCard);
export const ReviewTask = later("tasks", part => part.ReviewTask);
export const DecisionQueue = later("decisions", part => part.DecisionQueue);
export const WaitingItem = later("decisions", part => part.WaitingItem);
export const NewAgentComposer = later("composer", part => part.NewAgentComposer);
export const PatternsPage = later("teams", part => part.PatternsPage);
export const SettingsPage = later("settings", part => part.SettingsPage);
export const ProjectsPage = later("projects", part => part.ProjectsPage);
export const ProgressFeed = later("progress", part => part.ProgressFeed);
export const CompactionMap = later("history", part => part.CompactionMap);
export const CompareView = later("compare", part => part.CompareView);
export const SessionPanel = later("panel", part => part.SessionPanel);
export const SubagentList = later("subagents", part => part.SubagentList);
export const ActivityRow = later("subagents", part => part.ActivityRow);
export const ProjectInfo = later("projectInfo", part => part.ProjectInfo);
export const OpenRepo = later("openRepo", part => part.OpenRepo);
