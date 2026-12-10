export type QueueKind =
  | 'answer'
  | 'failed'
  | 'read'
  | 'merge'
  | 'review'
  | 'conflict'
  | 'ci'
  | 'wait'

export type QueueView = 'board' | 'queue' | 'merge'

export type QueueItem = {
  id: string
  kind: QueueKind
  title: string
  story: string
  score: number
  unblocks: number
  waitingSince: string
  sessionLink?: string
  prUrl?: string
  prNumber?: number
  issueId?: string
  issueUrl?: string
}

// What is true right now, keyed so a board row can be checked against it.
export type Live = {
  sessions: Record<string, { state: string; title: string; link?: string }>
  prs: Record<string, { kind: QueueKind | 'draft'; url: string }>
  issues: Record<string, { isOpen: boolean; url?: string }>
}

export type QueueSnapshot = {
  // Scoped to the shown chief's sessions and PRs; everything when no board is shown.
  items: QueueItem[]
  // The chiefs of staff with a board, for a session that is not one to pick from.
  chiefs: { writer: string; project: string }[]
  // The chief whose board this session shows, and whether that is this session.
  shown: string | null
  isOwn: boolean
  live: Live
  updatedAt: number
  errors: string[]
  isLoading: boolean
}

export type BoardItem = {
  title: string
  // One line: why this needs the user and what it unblocks.
  why?: string
  // A short verb for what the user does: Answer, Merge, Decide, Do by hand.
  action?: string
  session?: string
  pr?: number
  issue?: string
}

export type BoardSection = { title: string; items: BoardItem[] }

export type Board = {
  project: string
  headline: string
  sections: BoardSection[]
  // The session that wrote it, which is told when the facts move.
  writer: string
  writtenAt: number
  // What needed the user when it was written.
  facts: string
}

declare module 'claude-code' {
  interface PluginState {
    'chief-of-staff': { snapshot: Shaped<QueueSnapshot>; view: QueueView; board: Shaped<Board | null>; isOn: boolean; chosen: string | null }
  }
}
