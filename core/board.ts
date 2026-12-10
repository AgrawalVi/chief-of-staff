import type { Board, BoardItem, BoardSection, Live, QueueItem, QueueKind } from './types.ts'

const MAX_SECTIONS = 8
const MAX_ITEMS = 40

// Kinds that need the user now, as against ones to glance at.
export const URGENT = new Set<QueueKind>(['answer', 'failed', 'merge', 'review'])

// One string that changes exactly when what needs the user changes.
export function factsOf(items: QueueItem[]): string {
  return items
    .filter(i => URGENT.has(i.kind))
    .map(i => `${i.id}:${i.kind}`)
    .sort()
    .join('|')
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined

// Reads the board tool's input; a string is what was wrong with it.
export function parseBoard(input: Record<string, unknown>): Pick<Board, 'project' | 'headline' | 'sections'> | string {
  const project = text(input.project, 80)
  const headline = text(input.headline, 400)
  if (!project) return 'project is required: the name of the project this board is for'
  if (!headline) return 'headline is required: the one thing the user should do next, and why'
  if (!Array.isArray(input.sections)) return 'sections must be a list'
  const sections: BoardSection[] = []
  let count = 0
  for (const raw of input.sections.slice(0, MAX_SECTIONS) as Record<string, unknown>[]) {
    const title = text(raw?.title, 60)
    if (!title || !Array.isArray(raw.items)) return 'each section needs a title and a list of items'
    const items: BoardItem[] = []
    for (const row of raw.items as Record<string, unknown>[]) {
      const name = text(row?.title, 160)
      if (!name) return `an item in "${title}" has no title`
      if (++count > MAX_ITEMS) return `a board holds at most ${MAX_ITEMS} items: keep what needs the user`
      items.push({
        title: name,
        why: text(row.why, 240),
        action: text(row.action, 24),
        session: text(row.session, 80),
        pr: typeof row.pr === 'number' ? row.pr : undefined,
        issue: text(row.issue, 24),
      })
    }
    sections.push({ title, items })
  }
  return { project, headline, sections }
}

export type Stamp = {
  // What is true of the row right now, for the user to read.
  notes: { text: string; color?: string }[]
  // The thing the row points at is finished, so the row is out of date.
  isDone: boolean
  sessionLink?: string
  prUrl?: string
  issueUrl?: string
}

const SESSION_NOTE: Record<string, { text: string; color?: string }> = {
  needs_input: { text: 'waiting on you', color: 'permission' },
  failed: { text: 'session failed', color: 'error' },
  working: { text: 'working' },
  unread: { text: 'finished, unread', color: 'suggestion' },
  idle: { text: 'idle' },
}

const PR_NOTE: Record<string, { text: string; color?: string }> = {
  merge: { text: 'approved, CI green', color: 'success' },
  review: { text: 'CI green', color: 'success' },
  ci: { text: 'CI red', color: 'error' },
  wait: { text: 'CI running' },
  conflict: { text: 'merge conflict', color: 'warning' },
  draft: { text: 'draft' },
}

// Checks one board row against what is true now.
export function stamp(item: BoardItem, live: Live): Stamp {
  const notes: Stamp['notes'] = []
  let isDone = false
  const session = item.session
    ? live.sessions[item.session] ?? live.sessions[`local_${item.session}`]
    : undefined
  if (session) notes.push(SESSION_NOTE[session.state] ?? { text: session.state })
  else if (item.session) notes.push({ text: 'session closed' })

  const pr = item.pr === undefined ? undefined : live.prs[String(item.pr)]
  if (pr) notes.push(PR_NOTE[pr.kind] ?? { text: pr.kind })
  else if (item.pr !== undefined) {
    notes.push({ text: 'merged or closed', color: 'merged' })
    isDone = true
  }

  const issue = item.issue ? live.issues[item.issue] : undefined
  if (issue && !issue.isOpen && item.pr === undefined) {
    notes.push({ text: 'issue closed', color: 'merged' })
    isDone = true
  }
  return { notes, isDone, sessionLink: session?.link, prUrl: pr?.url, issueUrl: issue?.url }
}
