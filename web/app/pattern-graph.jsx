import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { NODE_H, NODE_W, edgeLines, layoutGraph, nodeTitle, overlayLines } from "@/lib/pattern-graph";
import { firedCounts, handoffKey, liveLine } from "@/lib/pattern-view";

// Nodes are roles, arrows are handoffs: solid when required, dashed for guidance. `used` is a run; `active` names the node it is on.
// `overlay` (runOverlay of a run) marks every live role, lists its instances' addresses, emphasizes the newest handoff's edge and labels each fired edge with its seqs.
// With `openTeam`, a node that runs a team (node.pattern) is a link to that team's own graph.
export function RoleGraph({ graph, active = "", used = null, label = "Pattern graph", openTeam = null, overlay = null }) {
  const markerId = "arrow" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const geo = layoutGraph(graph);
  const fired = used ? firedCounts(used) : null;
  return <svg viewBox={`0 0 ${geo.width} ${geo.height}`} role={openTeam && graph.nodes.some(node => node.pattern) ? "group" : "img"} aria-label={label} className="h-auto w-full text-muted-foreground">
    <defs>
      <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
        <path d="M0,0 L10,5 L0,10 z" className="fill-current"/>
      </marker>
    </defs>
    {geo.edges.map(edge => {
      const key = handoffKey(edge);
      const latest = overlay?.latest === key;
      const [first, second] = overlay ? overlayLines(edge, overlay.path.get(key) ?? []) : edgeLines(edge, fired ? fired(edge) : null);
      const width = Math.max(first.length, second.length) * 6.6 + 14;
      const left = edge.anchor === "end" ? edge.lx - width + 4 : edge.anchor === "middle" ? edge.lx - width / 2 : edge.lx - 4;
      const x = edge.anchor === "start" ? edge.lx + 4 : edge.lx;
      return <g key={edge.index}>
        <path d={edge.path} fill="none" className={latest ? "stroke-foreground" : "stroke-current"} strokeWidth={latest ? "3" : "1.5"} strokeDasharray={edge.required ? undefined : "5 4"} markerEnd={`url(#${markerId})`}>
          <title>{`${edge.from} → ${edge.to}: "${edge.on}" (${edge.required ? "required" : "guidance"}, ${edge.kind})`}</title>
        </path>
        <rect x={left} y={edge.ly - 15} width={width} height={30} rx={8} className={latest ? "fill-background stroke-foreground" : "fill-background stroke-border"} strokeWidth="1"/>
        <text x={x} y={edge.ly - 2} textAnchor={edge.anchor} fontSize="11" className="fill-foreground font-mono">{first}</text>
        <text x={x} y={edge.ly + 11} textAnchor={edge.anchor} fontSize="10" className="fill-muted-foreground font-mono">{second}</text>
      </g>;
    })}
    {geo.nodes.map(node => {
      const holders = overlay?.live.get(node.id) ?? [];
      const isActive = node.id === active || holders.length > 0;
      const detail = holders.length ? liveLine(holders) : node.detail ?? (node.pattern ? `runs @${node.pattern}` : [node.agent, node.skill].filter(Boolean).join(" · "));
      const opens = Boolean(openTeam && node.pattern);
      const link = opens ? {
        role: "link", tabIndex: 0, "aria-label": `Open team ${node.pattern}`, className: "group cursor-pointer outline-none",
        onClick: () => openTeam(node.pattern),
        onKeyDown: event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openTeam(node.pattern); } },
      } : {};
      return <g key={node.id} {...link}>
        <rect x={node.x} y={node.y} width={NODE_W} height={NODE_H} rx={10} strokeWidth="1.5"
          className={cn(isActive ? "fill-live/15 stroke-live" : node.done ? "fill-muted stroke-border" : "fill-card stroke-border",
            opens && "group-hover:stroke-foreground group-focus-visible:stroke-ring group-focus-visible:[stroke-width:3]")}>
          <title>{holders.length ? [node.id, ...holders.map(holder => holder.address || "not started")].join(" · ") : node.id}</title>
        </rect>
        <text x={node.x + NODE_W / 2} y={node.y + 19} textAnchor="middle" fontSize="13" fontWeight="600" className="fill-foreground font-mono">{nodeTitle(node)}</text>
        {detail && <text x={node.x + NODE_W / 2} y={node.y + 36} textAnchor="middle" fontSize="10" className={isActive ? "fill-foreground" : "fill-muted-foreground"}>
          {detail.length > 22 ? `${detail.slice(0, 21)}…` : detail}</text>}
        {node.fallback && <text x={node.x + NODE_W / 2} y={node.y + 52} textAnchor="middle" fontSize="9" className={cn("font-mono", isActive ? "fill-foreground" : "fill-muted-foreground")}>
          <title>{`Fallback when the subscription runs out: ${node.fallback}`}</title>
          {`fallback ${node.fallback.length > 14 ? `${node.fallback.slice(0, 13)}…` : node.fallback}`}</text>}
      </g>;
    })}
  </svg>;
}

// One line per handoff: from -> to, the event that triggers it, and whether the run enforces it.
export function HandoffDiagram({ handoffs }) {
  return <ol className="flex flex-col gap-1 font-mono text-xs">
    {handoffs.map((handoff, index) => <li key={index} className="flex flex-wrap items-center gap-1">
      <span className="rounded border px-1">{handoff.from}</span>
      <span>→</span>
      <span className="rounded border px-1">{handoff.to}</span>
      <span className="text-muted-foreground">&quot;{handoff.on}&quot;</span>
      <span className={handoff.required ? "text-foreground" : "text-muted-foreground"}>
        {handoff.required ? "required" : "guidance"}{handoff.cap !== undefined ? ` · max ${handoff.cap}` : ""}
      </span>
    </li>)}
  </ol>;
}

// Two clicks: the first asks, the second runs the action.
export function ConfirmButton({ label, question, confirmLabel, onConfirm, disabled, variant = "outline" }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button type="button" size="sm" variant={variant} disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>;
  return <span className="flex flex-wrap items-center gap-2 text-xs">
    <span>{question}</span>
    <Button type="button" size="sm" variant="destructive" disabled={disabled} onClick={() => { setAsking(false); onConfirm(); }}>{confirmLabel}</Button>
    <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>Keep</Button>
  </span>;
}
