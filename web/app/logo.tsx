// The temmo mark: a lowercase t whose crossbar is an axle held by a linchpin, in one colour (docs/logo.svg has the colours).
import { cn } from "@/lib/utils";

const MARK = "M9 3h12v9h7.5v9H21v11a4 4 0 0 0 4 4h16v9H25A16 16 0 0 1 9 29v-8H2v-9h7zM41.5 12H46v9h-4.5zM29 10a6 6 0 0 1 12 0h-2.5v18a3.5 3.5 0 0 1-7 0V10z";

/** The mark in the accent colour; decorative, so the wordmark beside it names the app. */
export function Logo({ className }: { className?: string }) {
  return <svg aria-hidden viewBox="0 0 32 32" fill="currentColor"
    className={cn("size-5 shrink-0 text-primary", className)}><path transform="scale(.66667)" d={MARK}/></svg>;
}
