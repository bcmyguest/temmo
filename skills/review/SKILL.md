---
name: review
description: Review a branch, commit or PR another agent wrote and return a verdict. Use when asked to review, check, or give a second opinion on a change, or when a brief says "Use the review skill". Reports faults only; it does not edit the change.
---

# Review a change

You did not write this change. Find the faults a user would hit, prove them, and put the verdict first.

## 1. Pin the target

- Record the full head hash and the base: `git rev-parse HEAD`, `git merge-base origin/main HEAD`. If the brief names a hash and HEAD differs, stop and say so.
- Read `AGENTS.md` or `CLAUDE.md`, the task's acceptance criteria, then `git diff <base>...<head>`.
- On a second look, check each earlier finding by its id first, then the new commits.

## 2. Find out what you can run

Run `git status --short` and one small test before anything else. Your report says which of these holds:

- `RAN`: you ran the tests and repros.
- `READ ONLY`: commands were refused. After one refusal, do not reword it or try another tool for the same thing. Use the file tools and mark every finding `unproven`.

Leave the author's checkout as you found it. Write repros and run builds in your own copy: `git clone --shared . "$(mktemp -d)/review"`, then check out the head hash there.

## 3. Look for

1. Wrong results, crashes, and lost work or data.
2. Security: untrusted input, secrets, wider permissions.
3. Broken behaviour outside the diff: read the callers of every changed function.
4. Tests weakened, deleted, or fitted to the code.
5. Docs, help text and published numbers that no longer match. Check each number against its source file.

Prove each suspicion: write the smallest failing test or command, run it on the head, then on the base. If it fails on both, it is not from this change; list it under notes. Ignore style and naming.

## 4. Report

Verdict and findings go in the first lines, so a cut-off report still carries them:

```
VERDICT: merge | fix first
CHECKED: RAN | READ ONLY, <test command>: <passed>/<failed>
COMMIT: <full hash>
RISK: low | medium | high, <what breaks if this is wrong>

[blocking] F1 path/file.ts:42 <what the user sees go wrong>; reproduced | unproven
[minor]    F2 path/file.ts:90 <...>; reproduced | unproven
```

Then, for each finding: the input or steps, the actual and expected result, the repro command, and the smallest fix. End with at most five one-line notes for things that should not hold the merge.

- `fix first` needs at least one blocking finding. A finding you could not prove blocks only when the code path is certain from reading; say so.
- No findings is a valid result. Do not invent one.
- Do not edit, commit, push or merge the change, and do not post outside this session unless the brief asks for it.

## One reviewer is the default

A review is one session with this skill. `review-swarm` is a team the operator can start instead: `temmo pattern start review-swarm "<pushed branch, head hash, acceptance criteria>"` runs three reviewers side by side, joins their findings, and sends blocking ones to a fixer. It costs several times one review and has not been shown to find more, so do not start or suggest it as a matter of course.
