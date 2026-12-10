import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Board, Live, QueueSnapshot } from '../core/types.ts'
import { URGENT, factsOf, parseBoard } from '../core/board.ts'
import { STALE_MS, issueKey, prKind, rank, repoRoot } from '../core/rank.ts'
import type { Issue, Pr, Session } from '../core/rank.ts'
import { fetchIssues, fetchPrs, fetchSessions } from './sources.ts'

const BOARD_KEY = 'board'
const PING_KEY = 'ping'
// The least time between two messages to the chief of staff about changed facts.
const PING_MS = 5 * 60_000

export const EMPTY: QueueSnapshot = {
  items: [],
  live: { sessions: {}, prs: {}, issues: {} },
  updatedAt: 0,
  errors: [],
  isLoading: false,
}

// Bump a tag when its value changes shape, so a reload drops the old value. The pane's
// file declares the same two, since a file reads only the atoms it declares.
const snapshot = atom({ plugin: 'chief-of-staff', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-3' })
const board = atom({ plugin: 'chief-of-staff', key: 'board' } as const, null, { shape: 'board-1' })

type Collected = { sessions: Session[]; prs: Pr[]; issues: Map<string, Issue>; now: number }

let last: Collected | undefined
let inFlight: Promise<void> | undefined

async function tellWriter($: EngineInterface, held: Board, facts: string, now: number, changed: string[]) {
  if (facts === held.facts) return
  const ping = await $.store.get(PING_KEY, { isVersioned: true })
  const sent = ping.value as { facts: string; at: number } | undefined
  if (sent?.facts === facts || now - (sent?.at ?? 0) < PING_MS) return
  // Every session that runs this mod sees the change; the versioned write lets one of them send.
  const claim = await $.store.set(PING_KEY, { facts, at: now }, { ifVersion: ping.version })
  if (!claim.isSet) return
  await $.session.send({
    to: { sessionId: held.writer },
    text:
      'Chief of staff board: what needs the user has changed since you wrote the board. ' +
      'Call mcp__chief-of-staff__facts, then rewrite the board with mcp__chief-of-staff__board. ' +
      `Now needing the user: ${changed.slice(0, 8).join('; ') || 'nothing'}.`,
  })
}

export function refresh($: EngineInterface): Promise<void> {
  inFlight ??= (async () => {
    await update($, snapshot, s => ({ ...s, isLoading: true }))
    const errors: string[] = []
    let sessions: Session[] = []
    try {
      sessions = await fetchSessions($)
    } catch (err) {
      errors.push(String(err))
    }
    const now = await $.clock.now()
    const fresh = sessions.filter(s => !s.isArchived && now - Date.parse(s.lastActivityAt) < STALE_MS)
    const roots = new Set(fresh.map(s => repoRoot(s.cwd)).filter(root => !root.includes('/scratch-workspaces/')))
    const prsByRepo = new Map<string, Pr[]>()
    await Promise.all(
      [...roots].map(async root => {
        try {
          prsByRepo.set(root, await fetchPrs($, root))
        } catch (err) {
          // A folder that is not a GitHub repo has no PRs: not worth a warning.
          if (!String(err).includes('not a git repository')) errors.push(String(err))
        }
      }),
    )
    const prs = [...prsByRepo.values()].flat()
    const titles = [...fresh.map(s => s.title), ...prs.map(pr => pr.title)]
    const keys = [...new Set(titles.map(issueKey).filter((key): key is string => !!key))]
    let issues = new Map<string, Issue>()
    try {
      issues = await fetchIssues($, keys, now)
    } catch (err) {
      // The queue still ranks by sessions and PR stacks without the tracker.
      errors.push(`Linear: ${String(err).slice(0, 200)}`)
    }
    last = { sessions: fresh, prs, issues, now }

    const live: Live = { sessions: {}, prs: {}, issues: {} }
    for (const s of fresh) live.sessions[s.sessionId] = { state: s.state ?? 'idle', title: s.title, link: s.link }
    for (const pr of prs) live.prs[String(pr.number)] = { kind: prKind(pr) ?? 'draft', url: pr.url }
    for (const issue of issues.values()) live.issues[issue.id] = { isOpen: issue.isOpen, url: issue.url }

    const items = rank(sessions, prsByRepo, issues, await $.session.id(), now)
    await update($, snapshot, () => ({ items, live, updatedAt: now, errors, isLoading: false }))
    const held = ((await $.store.get(BOARD_KEY)) as Board | undefined) ?? null
    await update($, board, () => held)
    const urgent = items.filter(i => URGENT.has(i.kind))
    $.ui.status(urgent.length ? `${urgent.length} waiting on you` : undefined)
    if (held) {
      await tellWriter($, held, factsOf(items), now, urgent.map(i => i.title)).catch(() => undefined)
    }
  })().finally(() => {
    inFlight = undefined
  })
  return inFlight
}

// What the chief of staff reads before writing the board: fresh, and nothing remembered.
export async function facts($: EngineInterface): Promise<string> {
  await refresh($)
  if (!last) return JSON.stringify({ error: 'nothing could be read' })
  const { sessions, prs, issues, now } = last
  const open = [...issues.values()].filter(i => i.isOpen)
  const held = await read($, snapshot)
  return JSON.stringify({
    readAt: new Date(now).toISOString(),
    errors: held.errors,
    needsUser: held.items.map(i => ({
      kind: i.kind,
      title: i.title,
      unblocks: i.unblocks,
      waitingSince: i.waitingSince,
      session: i.id.startsWith('s:') ? i.id.slice(2) : undefined,
      pr: i.prNumber,
      issue: i.issueId,
    })),
    sessions: sessions
      .filter(s => !s.sideChat)
      .map(s => ({
        id: s.sessionId,
        title: s.title,
        state: s.state,
        startedBy: s.startedBy,
        issue: issueKey(s.title),
        pr: s.prState === 'OPEN' ? s.prNumber : undefined,
        lastActivityAt: s.lastActivityAt,
      })),
    prs: prs.map(pr => ({
      number: pr.number,
      title: pr.title,
      status: prKind(pr) ?? 'draft',
      issue: issueKey(pr.title),
      updatedAt: pr.updatedAt,
    })),
    openIssues: open.map(i => ({
      id: i.id,
      title: i.title,
      milestone: i.milestone,
      blocks: i.blocks.filter(id => issues.get(id)?.isOpen),
      blockedBy: open.filter(o => o.blocks.includes(i.id)).map(o => o.id),
    })),
  })
}

// Saves the board the chief of staff wrote; a string result is what was wrong with it.
export async function saveBoard($: EngineInterface, input: Record<string, unknown>): Promise<string | Board> {
  const parsed = parseBoard(input)
  if (typeof parsed === 'string') return parsed
  await refresh($)
  const held = await read($, snapshot)
  const saved: Board = {
    ...parsed,
    writer: await $.session.id(),
    writtenAt: await $.clock.now(),
    facts: factsOf(held.items),
  }
  await $.store.set(BOARD_KEY, saved)
  await update($, board, () => saved)
  return saved
}
