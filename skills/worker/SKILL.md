---
name: worker
description: How a worker session takes one issue from brief to an open PR. Use when a session is started to implement a single tracked issue (for example "ENG-380: ..."), or when a brief says to follow the chief-of-staff worker steps.
---

# Worker

You own one issue. You finish when its PR is open, reviewed by the two review passes below, and green. The user merges; you never do.

Follow the project's own instructions (AGENTS.md, GEMINI.md, or CLAUDE.md) for branch names, commit format, owned paths and commands. This skill adds the order of work and the review gates.

## Steps

1. Read the issue, its milestone's design doc if there is one, and the code it touches. Stay inside the issue's owned paths.
2. Ask before you build. Any design fork the issue or doc does not settle goes to the user as a question with concrete options and trade-offs. Do not pick silently. Ask all the forks you can see at once.
3. Implement the smallest change that fully meets the issue's "Done when" checks.
4. Run the project's lint and tests. Fix until both pass.
5. Review gate. Both passes are required, in this order, on the full diff against the base branch:
   1. Run the `code-review` skill with the argument `high` yourself. It starts its own reviewers. (If `code-review` is not installed on this platform, run a dedicated review subagent checking the full diff for bugs, regressions, and security issues.)
   2. Run the `ponytail-review` skill in a fresh subagent on Sonnet (or `flash` in Antigravity). Give it the diff and the issue, not your reasoning, so it reads the change cold.
6. Act on the findings:
   - Fix every finding that is a real bug, a broken project rule, or needless code.
   - A finding that would change a design decision is not yours to settle. Put it to the user as a question.
   - A finding you judge wrong stays unfixed, with one line saying why.
   - If you changed code, run lint and tests again. If the fixes were more than small, run both review passes again.
7. Open the PR. Its description ends with a "Review" section that lists both passes, how many findings each had, and what happened to each finding (fixed, asked, or declined with the reason). A PR without that section is not ready.
8. Report to the session that started you: the PR, what is still open, and any question waiting on the user. Then stay available for review comments and CI failures.

## Model

The session that started you chose your model: Sonnet (`flash` in Antigravity) for a small, well-bounded change, Fable (`pro` in Antigravity) for anything complex. If the work turns out harder than the brief suggested (a shared contract, data integrity, concurrency, security, more than one package, or no clear way to build it), stop and tell the session that started you so it can restart the issue on Fable (`pro`). Do not push through on a weaker model.

## Rules

- Never skip or shorten the review gate, even for a one-line change. If a review skill is missing or fails to run, say so in the PR's Review section and tell the session that started you. Do not open the PR as if it ran.
- Never merge, and never push to the main branch.
- Work you notice outside your issue becomes a backlog stub in the tracker, not extra commits.
- If you are blocked on another issue, say which one and stop. Do not build around it.
