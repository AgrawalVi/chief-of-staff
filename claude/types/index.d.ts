// Self-contained type contract required by Claude Code plugin validation (no external imports allowed).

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

export type Live = {
  sessions: Record<string, { state: string; title: string; link?: string }>
  prs: Record<string, { kind: QueueKind | 'draft'; url: string }>
  issues: Record<string, { isOpen: boolean; url?: string }>
}

export type QueueSnapshot = {
  items: QueueItem[]
  live: Live
  updatedAt: number
  errors: string[]
  isLoading: boolean
}

export type BoardItem = {
  title: string
  why?: string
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
  writer: string
  writtenAt: number
  facts: string
}

declare module 'claude-code' {
  interface PluginState {
    'chief-of-staff': { snapshot: Shaped<QueueSnapshot>; view: QueueView; board: Shaped<Board | null>; isOn: boolean }
  }
}
