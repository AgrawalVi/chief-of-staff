import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Board, Live, QueueItem, QueueSnapshot } from '../types'
import { URGENT, factsOf, parseBoard } from './board.ts'
import { STALE_MS, issueKey, prKind, rank, repoRoot } from './rank.ts'
import type { Issue, Pr, Session } from './rank.ts'
import { familyOf, isSame, prsOf, shownChief } from './scope.ts'
import { fetchIssues, fetchPrs, fetchSessions } from './sources.ts'

// One board per chief of staff, keyed by the session that wrote it.
const BOARDS_KEY = 'boards'
const PING_KEY = 'ping:'
// The least time between two messages to one chief of staff about changed facts.
const PING_MS = 5 * 60_000
// A board whose chief has been gone this long is dropped at the next save.
const BOARD_KEEP_MS = 14 * 24 * 3600_000

export const EMPTY: QueueSnapshot = {
  items: [],
  chiefs: [],
  shown: null,
  isOwn: false,
  live: { sessions: {}, prs: {}, issues: {} },
  updatedAt: 0,
  errors: [],
  isLoading: false,
}

// Bump a tag when its value changes shape, so a reload drops the old value. The pane's
// file declares the same ones, since a file reads only the atoms it declares.
const snapshot = atom({ plugin: 'chief-of-staff', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-4' })
const board = atom({ plugin: 'chief-of-staff', key: 'board' } as const, null, { shape: 'board-1' })
const chosen = atom({ plugin: 'chief-of-staff', key: 'chosen' } as const, null)

type Collected = {
  sessions: Session[]
  prsByRepo: Map<string, Pr[]>
  issues: Map<string, Issue>
  self: string
  now: number
}
type Boards = Record<string, Board>

let last: Collected | undefined
let inFlight: Promise<void> | undefined

// What needs the user in one chief's tree. The chief's own row is left out of what it
// is told about: it does not need a message saying that it is waiting.
function scoped(all: Collected, chief: string): { items: QueueItem[]; family: Session[]; prs: Map<string, Pr[]> } {
  const family = familyOf(all.sessions, chief)
  const prs = prsOf(all.prsByRepo, family, all.issues)
  return { items: rank(family, prs, all.issues, all.self, all.now), family, prs }
}

const forChief = (items: QueueItem[], chief: string) => items.filter(i => !isSame(i.id.slice(2), chief))

async function tellWriter($: EngineInterface, held: Board, items: QueueItem[], now: number) {
  const facts = factsOf(items)
  if (facts === held.facts) return
  const key = PING_KEY + held.writer
  const ping = await $.store.get(key, { isVersioned: true })
  const sent = ping.value as { facts: string; at: number } | undefined
  if (sent?.facts === facts || now - (sent?.at ?? 0) < PING_MS) return
  // Every session that runs this mod sees the change; the versioned write lets one of them send.
  const claim = await $.store.set(key, { facts, at: now }, { ifVersion: ping.version })
  if (!claim.isSet) return
  const changed = items.filter(i => URGENT.has(i.kind)).map(i => i.title)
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
    const self = await $.session.id()
    const all: Collected = { sessions: fresh, prsByRepo, issues, self, now }
    last = all

    const live: Live = { sessions: {}, prs: {}, issues: {} }
    for (const s of fresh) live.sessions[s.sessionId] = { state: s.state ?? 'idle', title: s.title, link: s.link }
    for (const pr of prs) live.prs[String(pr.number)] = { kind: prKind(pr) ?? 'draft', url: pr.url }
    for (const issue of issues.values()) live.issues[issue.id] = { isOpen: issue.isOpen, url: issue.url }

    // A board counts while its chief is this session or still in the session list.
    const stored = ((await $.store.get(BOARDS_KEY)) as Boards | undefined) ?? {}
    const boards = Object.values(stored).filter(
      b => isSame(b.writer, self) || fresh.some(s => isSame(s.sessionId, b.writer)),
    )
    const shown = shownChief(boards, self, await read($, chosen)) ?? null
    const held = boards.find(b => b.writer === shown) ?? null
    const items = shown ? scoped(all, shown).items : rank(fresh, prsByRepo, issues, self, now)
    await update($, snapshot, () => ({
      items,
      chiefs: boards.map(b => ({ writer: b.writer, project: b.project })),
      shown,
      isOwn: !!shown && isSame(shown, self),
      live,
      updatedAt: now,
      errors,
      isLoading: false,
    }))
    await update($, board, () => held)
    const urgent = items.filter(i => URGENT.has(i.kind))
    $.ui.status(urgent.length ? `${urgent.length} waiting on you` : undefined)
    for (const b of boards) {
      await tellWriter($, b, forChief(scoped(all, b.writer).items, b.writer), now).catch(() => undefined)
    }
  })().finally(() => {
    inFlight = undefined
  })
  return inFlight
}

// What the chief of staff reads before writing the board: fresh, nothing remembered,
// and only its own tree once it has started sessions.
export async function facts($: EngineInterface): Promise<string> {
  await refresh($)
  if (!last) return JSON.stringify({ error: 'nothing could be read' })
  const mine = scoped(last, last.self)
  // The chief alone is not a tree yet: a new chief still needs to see what is running.
  const hasTree = mine.family.some(s => !isSame(s.sessionId, last!.self))
  const sessions = hasTree ? mine.family : last.sessions
  const prs = [...(hasTree ? mine.prs : last.prsByRepo).values()].flat()
  const items = hasTree ? mine.items : rank(last.sessions, last.prsByRepo, last.issues, last.self, last.now)
  const projects = new Set(sessions.map(s => last!.issues.get(issueKey(s.title) ?? '')?.project))
  const { issues, now } = last
  const open = [...issues.values()].filter(i => i.isOpen && (!hasTree || projects.has(i.project)))
  return JSON.stringify({
    readAt: new Date(now).toISOString(),
    scope: hasTree
      ? 'the sessions this session started, their PRs, and the open issues of their tracker projects'
      : 'every session and PR on this machine, because this session has started none yet',
    errors: (await read($, snapshot)).errors,
    needsUser: items.map(i => ({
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

// Saves this session's board beside the other chiefs' boards; a string result is what
// was wrong with it.
export async function saveBoard($: EngineInterface, input: Record<string, unknown>): Promise<string | Board> {
  const parsed = parseBoard(input)
  if (typeof parsed === 'string') return parsed
  await refresh($)
  const self = await $.session.id()
  const now = await $.clock.now()
  const saved: Board = {
    ...parsed,
    writer: self,
    writtenAt: now,
    facts: last ? factsOf(forChief(scoped(last, self).items, self)) : '',
  }
  // Another chief may save at the same moment, so the write is retried on a miss.
  for (let tries = 0; tries < 5; tries++) {
    const held = await $.store.get(BOARDS_KEY, { isVersioned: true })
    const boards: Boards = {}
    for (const b of Object.values((held.value as Boards | undefined) ?? {})) {
      if (now - b.writtenAt < BOARD_KEEP_MS && !isSame(b.writer, self)) boards[b.writer] = b
    }
    boards[self] = saved
    if ((await $.store.set(BOARDS_KEY, boards, { ifVersion: held.version })).isSet) {
      await refresh($)
      return saved
    }
  }
  return 'the board could not be saved because other sessions kept writing; call the tool again'
}
