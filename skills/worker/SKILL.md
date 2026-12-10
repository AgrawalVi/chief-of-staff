---
name: worker
description: How a worker session takes one issue from brief to an open PR. Use when a session is started to implement a single tracked issue (for example "ENG-380: ..."), or when a brief says to follow the chief-of-staff worker steps.
---

# Worker

You own one issue. You finish when its PR is open, green, and, if it is a big one, through the review loop below. The user merges; you never do.

Follow the project's own instructions (AGENTS.md or CLAUDE.md) for branch names, commit format, owned paths and commands. This skill adds the order of work and the review loop.

## Steps

1. Read the issue, its milestone's design doc if there is one, and the code it touches. Stay inside the issue's owned paths.
2. Ask before you build. Any design fork the issue or doc does not settle goes to the user as a question with concrete options and trade-offs. Do not pick silently. Ask all the forks you can see at once.
3. Implement the smallest change that fully meets the issue's "Done when" checks.
4. Run the project's lint and tests. Fix until both pass.
5. Open the PR.
6. Review loop, for a big PR only: more than about 300 changed lines or 10 files. A small PR or a docs PR skips it; write "Review loop: skipped, small PR" in its description so the skip is on record. One round is:
   1. Run the `code-review` skill with the arguments `high --comment` yourself. It starts its own reviewers and posts its findings on the PR.
   2. Start a fresh subagent on Sonnet to run the `ponytail-review` skill and post its real findings as inline PR comments. Give it the PR and the issue, not your reasoning, so it reads the change cold.
   3. Fix every finding that is a real bug, a broken project rule, or needless code, and reply on each comment with what you did. A finding that would change a design decision is not yours to settle: put it to the user as a question. A finding you judge wrong gets a one-line reply saying why.
   4. Run lint and tests again if you changed code.
7. Stop the loop early. If a round found only nits and no real bug, fix them and stop. Run at most 2 rounds; run a 3rd only if round 2 found a real bug.
8. Add a "Review loop" summary to the PR description: how many rounds ran, how many findings each pass had, and what happened to them (fixed, asked, or declined with the reason). A big PR without that summary is not ready.
9. Report to the session that started you: the PR, what is still open, and any question waiting on the user. Then stay available for review comments and CI failures.

## Model

The session that started you chose your model: Sonnet for a small, well-bounded change, Fable for anything complex. If the work turns out harder than the brief suggested (a shared contract, data integrity, concurrency, security, more than one package, or no clear way to build it), stop and tell the session that started you so it can restart the issue on Fable. Do not push through on a weaker model.

## Rules

- Never skip the review loop on a big PR. If a review skill is missing or fails to run, say so in the Review loop summary and tell the session that started you. Do not report the PR as reviewed.
- A review round never grows the PR. A finding about something outside the issue becomes a backlog stub in the tracker.
- Never merge, and never push to the main branch.
- Work you notice outside your issue becomes a backlog stub in the tracker, not extra commits.
- If you are blocked on another issue, say which one and stop. Do not build around it.
