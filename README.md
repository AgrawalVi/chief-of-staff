# chief-of-staff

A plugin for **Claude Code** and **Antigravity** for running a large project as a tree of agent sessions: one chief of staff, a lead per milestone, a worker per issue. It gives you a pane that shows what needs you next, and skills that keep every session on the same workflow.

## What you get

**A board pane.**
- In **Claude Code**, type `/chief-of-staff` in a session to open it.
- In **Antigravity**, open **Chief of staff** from the side pane `+` menu or the left sidebar (an MCP App backed by the bundled `chief-of-staff` MCP server).

The chief of staff session writes every row: what to answer, merge or decide, in the order that unblocks the most. The pane checks each row against live state (session waiting, CI green, merged) and strikes rows that are done. Two more tabs show the raw feed of sessions and pull requests.

**Two tools for the chief of staff.**

- `facts` (`mcp__chief-of-staff__facts` in Claude Code) reads the current state of your sessions/conversations, open pull requests and Linear issues, with a computed ranking. The chief of staff calls it instead of relying on memory.
- `board` (`mcp__chief-of-staff__board` in Claude Code) replaces the board (and in Antigravity, calling it with `{}` opens the current board in the pane).

In Claude Code, when what needs you changes, the mod messages the session that wrote the board so it rewrites it (at most once every five minutes). In Antigravity, the pane auto-refreshes every two minutes and includes a one-click **Ask chief to update** button.

**Three skills.**

- `chief`: shapes the project with you, splits it into milestones, starts the leads, and keeps the board.
- `milestone-lead`: writes the milestone's design doc, runs three review subagents on it (gaps, slicing, simplicity), asks you the open questions, creates the issues, and starts a worker for each unblocked one.
- `worker`: builds one issue. Before opening a pull request it must run `code-review` at `high` (or a dedicated diff review subagent when `code-review` is not installed) and `ponytail-review`, and list both in the PR description.

You answer every design fork and merge every pull request. No session does either for you.

## Requirements

- The `gh` CLI, signed in.
- The `ponytail-review` skill, for the worker's second review pass.
- **For Claude Code:**
  - The Claude desktop app's Code tab (the mod reads the session list from it and opens sessions through its links).
  - The Linear connector, connected in the session (optional; without it the board still ranks by session nesting and PR stacks).
  - macOS, for opening links.
- **For Antigravity:**
  - Node.js 20+.
  - Optional: `LINEAR_API_KEY` in your environment for Linear blocking-relation ranking (without it, the board still ranks by conversations and PR stacks).

## Install

### Antigravity

Clone this repository directly into your Antigravity plugins directory:

```bash
git clone https://github.com/AgrawalVi/chief-of-staff.git ~/.gemini/config/plugins/chief-of-staff
```

Antigravity discovers `plugin.json`, `mcp_config.json`, and `skills/` automatically with no build or `npm install` step required (the bundled MCP server and board UI are committed under `antigravity/dist/`).

### Claude Code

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
2. Open the pane: type `/chief-of-staff` in Claude Code, or click **+** in the side pane (or sidebar) and choose **Chief of staff** in Antigravity.
3. Work the board from the top.

In Claude Code, the mod stays asleep in a session until you type `/chief-of-staff` there or that session writes a board.

## Your project's own rules

The skills hold the order of work and the review gates. They do not replace your repository's `AGENTS.md`, `GEMINI.md`, or `CLAUDE.md`. Every session still loads those, and the skills tell each role to follow them for branch names, commit format, owned paths, where docs live and the issue template.

Session titles and PR titles should name the issue key (for example `ENG-380: ...`). That is how the plugin joins sessions, pull requests and issues.

Record dependencies between issues as blocking relations in Linear. The ranking counts them.

## Develop

### Claude Code

```bash
claude plugin validate .
claude plugin test .
```

### Antigravity

```bash
npm install
npm run build:antigravity
npm run test:antigravity
```
