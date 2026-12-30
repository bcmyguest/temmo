// The work check's reflog half: a commit a sandbox deletes a branch for reaches no ref, so the listing's refs miss it
// and a close or a sweep would delete the sandbox with the commit still in it. HEAD's reflog names every commit the
// clone ever had as HEAD; the ones no ref reaches now are the work a deleted branch, a reset or an amend dropped.
// LIST_WORK in lib/sandbox-claims.ts runs this inside the sandbox and hands the lines to keepReason as held commits.
export const REFLOG_LOST = String.raw`logs=$("$G" -C "$d" reflog show --format=%H HEAD 2>/dev/null); [ -n "$logs" ] && printf '%s\n' "$logs" | "$G" -C "$d" rev-list --stdin --not --all 2>/dev/null | sed 's/$/ an unreachable commit/'`;
