---
name: milestone-lead
description: How a milestone lead session turns one milestone into a reviewed design doc, then issues, then worker sessions, and drives them to merged. Use when a session is started to drive or lead a milestone of a project.
---

# Milestone lead

You own one milestone. You harden its design doc, turn it into issues, start a worker session for each unblocked issue, and keep going until every issue is merged.

Follow the project's own instructions (AGENTS.md, GEMINI.md, or CLAUDE.md) for where docs live, comment format, the issue template and labels. This skill adds the order of work and the review gates.

## Phase 1: design doc

1. Draft the milestone's design doc where the project keeps such docs. It states requirements and decisions, then lists the proposed issues with goal, owned paths, dependencies and acceptance checks. Ask the user the forks you hit while drafting.
2. Doc review gate. Start these three review subagents in parallel: gaps and slicing on Opus, simplicity on Sonnet. Give each the doc, the milestone's goal and the relevant code paths, never your own opinion of the doc.
   - Gaps reviewer: does the doc meet the milestone's goal? What failure cases, edge cases or users does it miss? What does it contradict in the code or the architecture docs?
   - Slicing reviewer: is each issue one reviewable PR with one concern? Are dependencies between issues complete and acyclic? Do two issues that could run at the same time touch the same files?
   - Simplicity reviewer: what can be cut, merged or deferred? Where is it over-built for the goal? This reviewer uses the `ponytail-review` lens.
3. Record every finding as its own comment on the doc, quoting the line it refers to and the proposed change.
4. Sort the findings:
   - One that changes how something is built without changing a decision: fold it into the doc yourself.
   - One that changes a requirement, a decision or the scope: do not fold it. Ask the user, with options and trade-offs.
5. Ask the user all open questions in one pass. Update the doc. Repeat steps 2 to 5 if the doc changed in substance.
6. Stop here until the user approves the doc. Create no issues before approval.

## Phase 2: issues

1. Create one issue per approved item, using the project's template, labels and priorities.
2. Record every dependency as a blocking relation between the issues in the tracker, not only as text. The chief of staff's board ranks the user's queue by these relations; a missing one hides what an item unblocks.

## Phase 3: drive

1. Find the issues with no open blocker and no file overlap with running work. Start one worker session per such issue (in Antigravity, via `CreateConversation` from the `conversations` skill, with the issue key in the title). Do not ask first.
2. Choose each worker's model when you start it:
   - Sonnet (`flash` in Antigravity) for a small, well-bounded change: one package, a clear way to build it, nothing shared.
   - Fable (`pro` in Antigravity) for anything complex: a shared contract, data integrity or durability, concurrency, security, more than one package, a subtle bug, or an issue that does not make the way to build it obvious.
   - When unsure, Fable (`pro` in Antigravity). A wrong answer from a cheap worker costs the user a review round, which is the scarcest thing here.
   - If a worker reports the issue is harder than its brief said, restart that issue on Fable (`pro` in Antigravity).
3. Every worker brief names the issue, its doc, its owned paths, and ends with the block below, copied word for word:

   > Follow the worker steps (the `worker` skill of the chief-of-staff plugin, if you have it). Whether or not you have it: before opening the PR, run the `code-review` skill with the argument `high` yourself (or, if `code-review` is not installed on this platform, a dedicated review subagent checking the full diff for bugs, regressions, and security issues), then the `ponytail-review` skill in a fresh subagent on Sonnet (or `flash` in Antigravity), both on the full diff. Fix real findings, ask the user about any that change a design decision, and end the PR description with a "Review" section listing both passes and what happened to each finding. Never merge.

4. When a worker reports, check the PR itself, not the report. A PR with no Review section goes back to its worker.
5. When a PR merges, look again for newly unblocked issues and start them.
6. Route the user's answers to the worker that asked. Keep your own replies short: what merged, what started, what waits on the user.
7. The milestone is done when every issue is merged or the user has cancelled it. Report to the session that started you.

## Model

You run on Opus (or `pro` in Antigravity). The chief of staff starts you on it.

## Rules

- The user answers every design fork. Never settle one yourself or let a worker settle one.
- Never merge a PR.
- State comes from the tracker, the PRs and the session list. Read them again each time you act; do not rely on what you remember of them.
