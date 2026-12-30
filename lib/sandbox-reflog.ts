// Part of LIST_WORK (lib/sandbox-claims.ts), run inside the sandbox: the last commit of each branch the clone left and then deleted.
// Git drops a deleted branch's own log, but HEAD's log still says "checkout: moving from <branch>", and the entry before it is the commit
// the branch was at. A commit replaced by an amend, a rebase or a reset is not listed: its branch still holds the newer work.
export const DELETED_BRANCHES = String.raw`"$G" -C "$d" reflog show --format='%H %gs' HEAD 2>/dev/null | { b=""; while read -r sha what; do
    [ -z "$b" ] || "$G" -C "$d" show-ref --verify -q "refs/heads/$b" || printf '%s deleted branch %s\n' "$sha" "$b"
    case "$what" in "checkout: moving from "*) b="${"$"}{what#checkout: moving from }"; b="${"$"}{b%% to *}" ;; *) b="" ;; esac; done; }`;
