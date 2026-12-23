"use client";
import { cn } from "@/lib/utils"
import { StickToBottom } from "use-stick-to-bottom"

// use-stick-to-bottom locks to the bottom again whenever short content shrinks, so stopScroll alone does not hold a view in place.
const stay = (_, { scrollElement }) => scrollElement.scrollTop

/** The scroll container; follow keeps it at its newest content, and without it the list never moves by itself. */
function ChatContainerRoot({
  children,
  className,
  follow = true,
  ...props
}) {
  return (
    <StickToBottom
      className={cn("flex overflow-hidden", className)}
      resize="smooth"
      initial={follow ? "instant" : false}
      targetScrollTop={follow ? undefined : stay}
      role="log"
      {...props}
    >
      {children}
    </StickToBottom>
  )
}

function ChatContainerContent({
  children,
  className,
  ...props
}) {
  return (
    <StickToBottom.Content
      scrollClassName="overflow-y-auto overscroll-contain"
      className={cn("flex w-full flex-col", className)}
      {...props}
    >
      {children}
    </StickToBottom.Content>
  )
}

function ChatContainerScrollAnchor({
  className,
  ...props
}) {
  return (
    <div
      className={cn("h-px w-full shrink-0 scroll-mt-4", className)}
      aria-hidden="true"
      {...props}
    />
  )
}

export { ChatContainerRoot, ChatContainerContent, ChatContainerScrollAnchor }
