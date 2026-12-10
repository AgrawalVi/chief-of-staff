# chief-of-staff

A Claude Code mod for running a large project as a tree of Claude sessions: one chief of staff, a lead per milestone, a worker per issue. It gives you a pane that shows what needs you next, and skills that keep every session on the same workflow.

## What you get

**A board pane.** Type `/chief-of-staff` in a session to open it. The chief of staff session writes every row: what to answer, merge or decide, in the order that unblocks the most. The pane checks each row against live state (session waiting, CI green, merged) and strikes rows that are done. Two more tabs show the raw feed of sessions and pull requests.

**Two tools for the chief of staff.**

- `mcp__chief-of-staff__facts` reads the current state of your sessions, open pull requests and Linear issues, with a computed ranking. The chief of staff calls it instead of relying on memory.
- `mcp__chief-of-staff__board` replaces the board.

Each chief of staff has its own board and sees only its own tree: the sessions it started, their pull requests, and the open issues of their Linear projects. Run two projects at once and neither overwrites the other. `/chief-of-staff` in a chief's own session shows its board. In any other session it shows the board written last, with a row of project names to switch when there is more than one.

When what needs you changes, the mod messages the session that wrote the board so it rewrites it. At most once every five minutes.

**Three skills.**

- `chief-of-staff:chief` shapes the project with you, splits it into milestones, starts the leads, and keeps the board.
- `chief-of-staff:milestone-lead` writes the milestone's design doc, runs three review subagents on it (gaps, slicing, simplicity), asks you the open questions, creates the issues, and starts a worker for each unblocked one.
- `chief-of-staff:worker` builds one issue. A big pull request (over about 300 changed lines or 10 files) goes through a review loop before it reaches you: `code-review` at `high` plus a fresh `ponytail-review` subagent, both posting on the PR, at most two rounds, with a summary in the PR description. Small and docs pull requests skip it.

You answer every design fork and merge every pull request. No session does either for you.

## Requirements

- The Claude desktop app's Code tab. The mod reads the session list from it and opens sessions through its links.
- The Linear connector, connected in the session. Without it the board still works, ranked by session nesting and PR stacks only.
- The `gh` CLI, signed in.
- macOS, for opening links.
- The `ponytail-review` skill, for the second pass of the review loop. `code-review` ships with Claude Code.

## Install

At the prompt of a terminal session:

```
/plugin install chief-of-staff --marketplace AgrawalVi/chief-of-staff
```

From a shell:

```
claude plugin install chief-of-staff --marketplace AgrawalVi/chief-of-staff
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `AgrawalVi/chief-of-staff`, then Add plugin.

## Use

1. Start a session and ask it to be your chief of staff for the project. It follows the `chief` skill.
2. Type `/chief-of-staff` to open the pane beside it.
3. Work the board from the top.

The mod stays asleep in a session until you type `/chief-of-staff` there or that session writes a board.

## Your project's own rules

The skills hold the order of work and the review gates. They do not replace your repository's `AGENTS.md` or `CLAUDE.md`. Every session still loads those, and the skills tell each role to follow them for branch names, commit format, owned paths, where docs live and the issue template.

Session titles and PR titles should name the issue key (for example `ENG-380: ...`). That is how the mod joins sessions, pull requests and issues.

Record dependencies between issues as blocking relations in Linear. The ranking counts them.

## Develop

```
claude plugin validate .
claude plugin test .
```
