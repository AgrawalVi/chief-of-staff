import type { QueueItem, QueueKind } from './types.ts'

export const STALE_MS = 14 * 24 * 3600_000
// An open PR no live session owns stops asking for attention after this long.
const ORPHAN_PR_MS = 3 * 24 * 3600_000
const MAX_ITEMS = 50

// Base weight per kind: how much of your attention it is worth before counting what it unblocks.
const BASE: Record<QueueKind, number> = {
  answer: 100,
  merge: 90,
  failed: 80,
  review: 60,
  read: 30,
  conflict: 20,
  ci: 15,
  wait: 5,
}

export type Session = {
  sessionId: string
  title: string
  cwd: string
  isArchived?: boolean
  state?: string
  prNumber?: number
  prState?: string
  lastActivityAt: string
  link?: string
  startedBy?: string
  sideChat?: boolean
}

export type Pr = {
  number: number
  title: string
  url: string
  isDraft: boolean
  reviewDecision: string
  mergeable: string
  headRefName: string
  baseRefName: string
  statusCheckRollup?: { status?: string; conclusion?: string; state?: string }[]
  updatedAt: string
}

export type Issue = {
  id: string
  title: string
  url?: string
  milestone?: string
  project?: string
  isOpen: boolean
  // Issues that cannot start until this one is done.
  blocks: string[]
}

const RED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

export function checks(pr: Pr): 'red' | 'pending' | 'green' {
  let isPending = false
  for (const c of pr.statusCheckRollup ?? []) {
    const verdict = (c.conclusion || c.state || '').toUpperCase()
    if (RED.has(verdict)) return 'red'
    if ((c.status && c.status !== 'COMPLETED') || verdict === 'PENDING' || verdict === 'EXPECTED') {
      isPending = true
    }
  }
  return isPending ? 'pending' : 'green'
}

// Worktrees live under <repo>/.claude/worktrees/<name>, so the part before that is the repo.
export function repoRoot(cwd: string): string {
  return cwd.split('/.claude/worktrees/')[0] ?? cwd
}

// The tracker key a session or PR title names, such as ENG-380.
export function issueKey(title: string): string | undefined {
  return /\b[A-Z][A-Z0-9]{1,9}-\d+\b/.exec(title)?.[0]
}

export function prKind(pr: Pr): QueueKind | null {
  if (pr.isDraft) return null
  if (pr.mergeable === 'CONFLICTING') return 'conflict'
  const ci = checks(pr)
  if (ci === 'red') return 'ci'
  if (ci === 'pending') return 'wait'
  return pr.reviewDecision === 'APPROVED' ? 'merge' : 'review'
}

function sessionKind(s: Session): QueueKind | null {
  if (s.state === 'needs_input') return 'answer'
  if (s.state === 'failed') return 'failed'
  if (s.state === 'unread') return 'read'
  return null
}

export function rank(
  sessions: Session[],
  prsByRepo: Map<string, Pr[]>,
  issues: Map<string, Issue>,
  selfId: string,
  now: number,
): QueueItem[] {
  const byId = new Map(sessions.map(s => [s.sessionId, s]))
  const children = new Map<string, Session[]>()
  for (const s of sessions) {
    if (!s.startedBy) continue
    children.set(s.startedBy, [...(children.get(s.startedBy) ?? []), s])
  }

  const rootOf = (s: Session): Session => {
    const seen = new Set<string>()
    let at = s
    while (at.startedBy && byId.has(at.startedBy) && !seen.has(at.startedBy)) {
      seen.add(at.startedBy)
      at = byId.get(at.startedBy)!
    }
    return at
  }

  const isActive = (s: Session) =>
    s.state === 'working' || s.state === 'needs_input' || s.state === 'unread' || s.prState === 'OPEN'

  const activeBelow = (id: string, seen = new Set<string>()): Session[] => {
    const found: Session[] = []
    for (const child of children.get(id) ?? []) {
      if (seen.has(child.sessionId)) continue
      seen.add(child.sessionId)
      if (isActive(child)) found.push(child)
      found.push(...activeBelow(child.sessionId, seen))
    }
    return found
  }

  // Open issues that wait, directly or through others, on this one.
  const downstream = (key: string | undefined, seen = new Set<string>()): Set<string> => {
    for (const next of (key && issues.get(key)?.blocks) || []) {
      if (seen.has(next) || !issues.get(next)?.isOpen) continue
      seen.add(next)
      downstream(next, seen)
    }
    return seen
  }

  const score = (kind: QueueKind, unblocks: number, since: string) => {
    const hours = Math.max(0, (now - Date.parse(since)) / 3600_000)
    return BASE[kind] * (1 + unblocks) + Math.min(48, hours)
  }

  const story = (key: string | undefined, fallback: string) => issues.get(key ?? '')?.milestone ?? fallback

  const items: QueueItem[] = []
  const isFresh = (s: Session) =>
    !s.isArchived && !s.sessionId.endsWith(selfId) && now - Date.parse(s.lastActivityAt) < STALE_MS

  for (const s of sessions) {
    if (!isFresh(s)) continue
    const kind = sessionKind(s)
    if (!kind) continue
    const key = issueKey(s.title)
    const waiting = downstream(key)
    // A side chat answers a question; nothing waits on it. A child session working a
    // waiting issue is that issue, so it is counted once.
    const unblocks = s.sideChat
      ? 0
      : waiting.size + activeBelow(s.sessionId).filter(c => !waiting.has(issueKey(c.title) ?? '')).length
    items.push({
      id: `s:${s.sessionId}`,
      kind,
      title: s.title,
      story: story(key, rootOf(s).title),
      score: score(kind, unblocks, s.lastActivityAt) * (s.sideChat ? 0.5 : 1),
      unblocks,
      waitingSince: s.lastActivityAt,
      sessionLink: s.link,
      prNumber: s.prState === 'OPEN' ? s.prNumber : undefined,
      issueId: issues.has(key ?? '') ? key : undefined,
      issueUrl: issues.get(key ?? '')?.url,
    })
  }

  for (const [root, prs] of prsByRepo) {
    const stackedOn = new Map<string, Pr[]>()
    for (const pr of prs) stackedOn.set(pr.baseRefName, [...(stackedOn.get(pr.baseRefName) ?? []), pr])
    const dependents = (pr: Pr, seen = new Set<number>()): Pr[] => {
      const found: Pr[] = []
      for (const next of stackedOn.get(pr.headRefName) ?? []) {
        if (seen.has(next.number)) continue
        seen.add(next.number)
        found.push(next, ...dependents(next, seen))
      }
      return found
    }

    for (const pr of prs) {
      const kind = prKind(pr)
      if (!kind) continue
      const owner = sessions.find(
        s => s.prNumber === pr.number && !s.sideChat && !s.isArchived && repoRoot(s.cwd) === root,
      )
      if (!owner && now - Date.parse(pr.updatedAt) > ORPHAN_PR_MS) continue
      const key = issueKey(pr.title) ?? (owner && issueKey(owner.title))
      const waiting = downstream(key)
      const unblocks =
        waiting.size + dependents(pr).filter(p => !waiting.has(issueKey(p.title) ?? '')).length
      items.push({
        id: `p:${root}#${pr.number}`,
        kind,
        title: `#${pr.number} ${pr.title}`,
        story: story(key, owner ? rootOf(owner).title : root.split('/').pop() ?? root),
        score: score(kind, unblocks, pr.updatedAt),
        unblocks,
        waitingSince: pr.updatedAt,
        sessionLink: owner?.link,
        prUrl: pr.url,
        prNumber: pr.number,
        issueId: issues.has(key ?? '') ? key : undefined,
        issueUrl: issues.get(key ?? '')?.url,
      })
    }
  }

  return items.sort((a, b) => b.score - a.score).slice(0, MAX_ITEMS)
}
