"use client";
import { Component, Suspense, createContext, lazy, useContext } from "react";
import { exceedsCap } from "@/lib/a2ui-size";
import { cn } from "@/lib/utils";

// The renderer is a large share of the page's script and most chats open with no card, so it loads apart from the messages.
const load = () => import("./surface-renderer");
const Rendered = lazy(load);

/** Fetch the renderer ahead of the first card, once the page is quiet. */
export function warmSurfaces() {
  // A failed fetch is retried by the card itself.
  const warm = () => void load().catch(() => {});
  if (typeof requestIdleCallback === "function") requestIdleCallback(warm, { timeout: 5_000 }); else setTimeout(warm, 2_000);
}

// The card shell shared with the legacy cards in web/app/cards.jsx.
export const CARD = "w-full max-w-full rounded-2xl border bg-card px-3.5 py-3 text-sm text-card-foreground shadow-surface [overflow-wrap:anywhere]";
// A2UI theme variables mapped onto the app's tokens, so both themes follow the app's light and dark values.
const THEME = {
  "--a2ui-color-background": "var(--card)", "--a2ui-color-on-background": "var(--card-foreground)",
  "--a2ui-color-surface": "var(--card)", "--a2ui-color-on-surface": "var(--card-foreground)",
  "--a2ui-color-primary": "var(--primary)", "--a2ui-color-on-primary": "var(--primary-foreground)",
  "--a2ui-color-primary-hover": "var(--primary)",
  "--a2ui-color-secondary": "var(--muted)", "--a2ui-color-on-secondary": "var(--foreground)",
  "--a2ui-color-secondary-hover": "var(--accent)",
  "--a2ui-color-border": "var(--border)", "--a2ui-border": "1px solid var(--border)",
  "--a2ui-color-input": "var(--background)", "--a2ui-color-on-input": "var(--foreground)",
  "--a2ui-font-size": "0.875rem", "--a2ui-line-height-body": "1.45",
  "--a2ui-button-font-weight": "500", "--a2ui-button-border-radius": "var(--radius-md)",
};
// Surfaces by id from the AG-UI stream, and the submit that posts a surface action (null when signed out).
export const SurfaceContext = createContext({ surfaces: {}, submit: null, disabled: false });

// A render error in a surface shows the legacy card instead of breaking the chat.
class SurfaceBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error("A2UI surface failed; showing the card", error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * The A2UI surface with this id in a card with a header row (head: the asking agent; kind: its label), or the fallback card
 * when the server sent none, the stream has no submit, or rendering fails, or the too-large card when the surface is over
 * the size cap. open lights the border while it waits for an answer; className adds to the card's.
 */
export function Surface({ id, fallback, head = null, kind = "", open = false, className = "" }) {
  const { surfaces, submit, disabled } = useContext(SurfaceContext);
  const operations = surfaces[id];
  if (!operations || !submit) return fallback;
  // Over the cap the surface never reaches the renderer, so its validation never sees it: the card says so instead.
  if (exceedsCap(operations)) return <section data-surface={id} className={cn(CARD, className)}>
    <p className="text-muted-foreground">This agent sent a screen that is too large to show.</p>
  </section>;
  // inert blocks taps and keys while the chat is busy or not connected, as the legacy card's disabled does.
  return <SurfaceBoundary fallback={fallback}>
    <section data-surface={id} inert={disabled || undefined} aria-disabled={disabled || undefined}
      className={cn(CARD, "flex flex-col gap-2.5", open && "border-primary/50", disabled && "opacity-60", className)} style={THEME}>
      {(head || kind) && <header className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        {head && <div className="flex min-w-0 items-center gap-2 font-medium text-foreground">{head}</div>}
        {kind && <span className="shrink-0 font-medium">{kind}</span>}
      </header>}
      <Suspense fallback={<p role="status" className="min-h-11 text-muted-foreground">Loading…</p>}><Rendered id={id} operations={operations} submit={submit}/></Suspense>
    </section>
  </SurfaceBoundary>;
}
