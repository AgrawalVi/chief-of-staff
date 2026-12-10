import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { Issue, Pr, Session } from '../hooks/rank.ts'

const execFileAsync = promisify(execFile)

const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']
const PR_FIELDS =
  'number,title,url,isDraft,reviewDecision,mergeable,headRefName,baseRefName,statusCheckRollup,updatedAt'
const RELATIONS_TTL_MS = 10 * 60_000
const CLOSED = new Set(['completed', 'canceled', 'duplicate'])

type AntigravityConversation = {
  id: string
  metadata?: {
    createTime?: string
    projectId?: string
    parentConversationId?: string
    tags?: string[]
  }
  annotations?: {
    title?: string
    tags?: string[]
    archived?: boolean
  }
  state?: {
    summary?: string
    runState?: string
    updateTime?: string
  }
}

function mapRunState(conv: AntigravityConversation): string {
  const tags = new Set([
    ...(conv.metadata?.tags ?? []),
    ...(conv.annotations?.tags ?? []),
  ].map(t => t.toLowerCase()))

  if (tags.has('needs_input') || tags.has('waiting') || tags.has('blocked')) return 'needs_input'
  if (tags.has('failed') || tags.has('error')) return 'failed'
  if (tags.has('unread')) return 'unread'

  const runState = conv.state?.runState
  if (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING') return 'working'
  return 'idle'
}

export function mapConversationToSession(
  conv: AntigravityConversation,
  defaultCwd: string,
  now: number,
): Session {
  const title = conv.annotations?.title?.trim() || conv.state?.summary?.trim() || conv.id
  return {
    sessionId: conv.id,
    title,
    cwd: defaultCwd,
    isArchived: Boolean(conv.annotations?.archived),
    state: mapRunState(conv),
    lastActivityAt: conv.state?.updateTime || conv.metadata?.createTime || new Date(now).toISOString(),
    startedBy: conv.metadata?.parentConversationId || undefined,
    link: `conversation://${conv.id}`,
  }
}

export async function fetchConversations(
  defaultCwd: string,
  now: number,
  projectId?: string,
): Promise<{ sessions: Session[]; error?: string }> {
  const address = process.env.ANTIGRAVITY_LS_ADDRESS?.trim()
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim()
  if (!address || !csrf) {
    return { sessions: [] }
  }

  const effectiveProjectId = projectId ?? process.env.ANTIGRAVITY_PROJECT_ID?.trim()
  const sessions: Session[] = []
  let pageToken: string | undefined

  try {
    do {
      const body: Record<string, unknown> = {
        pageSize: 100,
        includeArchived: false,
      }
      if (effectiveProjectId) body.projectId = effectiveProjectId
      if (pageToken) body.pageToken = pageToken

      const res = await fetch(`http://${address}/product.v1.ConversationService/ListConversations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        return {
          sessions: [],
          error: `ConversationService HTTP ${res.status}: ${text.slice(0, 160)}`,
        }
      }
      const data = (await res.json()) as {
        conversations?: AntigravityConversation[]
        nextPageToken?: string
      }
      for (const conv of data.conversations ?? []) {
        sessions.push(mapConversationToSession(conv, defaultCwd, now))
      }
      pageToken = data.nextPageToken || undefined
    } while (pageToken && sessions.length < 200)

    return { sessions }
  } catch (err) {
    return {
      sessions: [],
      error: `ConversationService: ${String(err).slice(0, 160)}`,
    }
  }
}

export async function resolveGitRoot(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      timeout: 5_000,
    })
    const root = stdout.trim()
    return root || null
  } catch {
    return null
  }
}

let ghPath: string | undefined

export async function fetchPrs(root: string): Promise<Pr[]> {
  const argv = ['pr', 'list', '--state', 'open', '--author', '@me', '--limit', '100', '--json', PR_FIELDS]
  for (const gh of ghPath ? [ghPath] : GH_CANDIDATES) {
    try {
      const { stdout } = await execFileAsync(gh, argv, { cwd: root, timeout: 30_000 })
      ghPath = gh
      return JSON.parse(stdout) as Pr[]
    } catch (err: unknown) {
      const e = err as { code?: string; stderr?: string; message?: string }
      if (e.code === 'ENOENT') continue
      ghPath = gh
      const msg = (e.stderr || e.message || String(err)).trim().slice(0, 200)
      throw new Error(`gh in ${root}: ${msg}`)
    }
  }
  throw new Error('gh not found')
}

type LinearGqlIssue = {
  identifier: string
  title?: string
  url?: string
  project?: { id: string; name: string } | null
  projectMilestone?: { name: string } | null
  state?: { type?: string } | null
  updatedAt?: string
  relations?: { nodes: { type: string; relatedIssue?: { identifier: string } | null }[] }
  inverseRelations?: { nodes: { type: string; issue?: { identifier: string } | null }[] }
}

const projectOf = new Map<string, string | null>()
const edgesOf = new Map<string, { updatedAt: string; readAt: number; blocks: string[]; blockedBy: string[] }>()

async function linearGql<T>(apiKey: string, query: string, variables: Record<string, unknown>): Promise<T | null> {
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: apiKey,
    },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`Linear HTTP ${res.status}`)
  const payload = (await res.json()) as { data?: T; errors?: { message: string }[] }
  if (payload.errors?.length) return null
  return payload.data ?? null
}

const ISSUE_PROJECT_QUERY = `
  query IssueProject($id: String!) {
    issue(id: $id) {
      identifier
      project { id }
    }
  }
`

const PROJECT_ISSUES_QUERY = `
  query ProjectIssues($projectId: ID!, $after: String) {
    project(id: $projectId) {
      issues(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          identifier
          title
          url
          project { id name }
          projectMilestone { name }
          state { type }
          updatedAt
        }
      }
    }
  }
`

const ISSUE_RELATIONS_QUERY = `
  query IssueRelations($id: String!) {
    issue(id: $id) {
      identifier
      relations {
        nodes {
          type
          relatedIssue { identifier }
        }
      }
      inverseRelations {
        nodes {
          type
          issue { identifier }
        }
      }
    }
  }
`

export async function fetchLinearIssues(keys: string[], now: number): Promise<Map<string, Issue>> {
  const apiKey = process.env.LINEAR_API_KEY?.trim()
  if (!apiKey || keys.length === 0) return new Map()

  await Promise.all(
    keys
      .filter(key => !projectOf.has(key))
      .map(async key => {
        const data = await linearGql<{ issue?: { project?: { id: string } | null } | null }>(
          apiKey,
          ISSUE_PROJECT_QUERY,
          { id: key },
        )
        projectOf.set(key, data?.issue?.project?.id ?? null)
      }),
  )

  const projects = new Set(keys.map(key => projectOf.get(key)).filter((id): id is string => Boolean(id)))
  const rows: LinearGqlIssue[] = []

  for (const projectId of projects) {
    let after: string | undefined
    do {
      const data = await linearGql<{
        project?: {
          issues?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
            nodes?: LinearGqlIssue[]
          }
        } | null
      }>(apiKey, PROJECT_ISSUES_QUERY, { projectId, after })
      const conn = data?.project?.issues
      rows.push(...(conn?.nodes ?? []))
      after = conn?.pageInfo?.hasNextPage ? (conn.pageInfo.endCursor ?? undefined) : undefined
    } while (after)
  }

  const isOpen = (row: LinearGqlIssue) => !CLOSED.has(row.state?.type ?? '')

  await Promise.all(
    rows.filter(isOpen).map(async row => {
      const had = edgesOf.get(row.identifier)
      if (had && had.updatedAt === (row.updatedAt ?? '') && now - had.readAt < RELATIONS_TTL_MS) return
      const data = await linearGql<{ issue?: LinearGqlIssue | null }>(apiKey, ISSUE_RELATIONS_QUERY, {
        id: row.identifier,
      })
      const blocks: string[] = []
      const blockedBy: string[] = []
      for (const rel of data?.issue?.relations?.nodes ?? []) {
        const target = rel.relatedIssue?.identifier
        if (!target) continue
        if (rel.type === 'blocks') blocks.push(target)
        else if (rel.type === 'blockedBy') blockedBy.push(target)
      }
      for (const rel of data?.issue?.inverseRelations?.nodes ?? []) {
        const source = rel.issue?.identifier
        if (!source) continue
        if (rel.type === 'blocks') blockedBy.push(source)
        else if (rel.type === 'blockedBy') blocks.push(source)
      }
      edgesOf.set(row.identifier, {
        updatedAt: row.updatedAt ?? '',
        readAt: now,
        blocks,
        blockedBy,
      })
    }),
  )

  const issues = new Map<string, Issue>()
  for (const row of rows) {
    issues.set(row.identifier, {
      id: row.identifier,
      title: row.title ?? row.identifier,
      url: row.url,
      milestone: row.projectMilestone?.name,
      project: row.project?.name,
      isOpen: isOpen(row),
      blocks: [...(edgesOf.get(row.identifier)?.blocks ?? [])],
    })
  }

  for (const row of rows.filter(isOpen)) {
    for (const blocker of edgesOf.get(row.identifier)?.blockedBy ?? []) {
      const from = issues.get(blocker)
      if (from && !from.blocks.includes(row.identifier)) from.blocks.push(row.identifier)
    }
  }

  return issues
}
