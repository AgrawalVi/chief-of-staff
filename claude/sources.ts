import type { EngineInterface } from 'claude-code'

import type { Issue, Pr, Session } from '../core/rank.ts'

const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']
const PR_FIELDS =
  'number,title,url,isDraft,reviewDecision,mergeable,headRefName,baseRefName,statusCheckRollup,updatedAt'
const RELATIONS_TTL_MS = 10 * 60_000
const CLOSED = new Set(['completed', 'canceled', 'duplicate'])

async function mcpJson(
  $: EngineInterface,
  server: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const result = await $.mcp.call(server, tool, args)
  const text = result.content.map(b => b.text ?? '').join('')
  return { isError: result.isError, text }
}

export async function fetchSessions($: EngineInterface): Promise<Session[]> {
  const { isError, text } = await mcpJson($, 'ccd_session_mgmt', 'list_sessions', { limit: 100 })
  if (isError) throw new Error(`list_sessions: ${text.slice(0, 200)}`)
  return JSON.parse(text) as Session[]
}

let ghPath: string | undefined

export async function fetchPrs($: EngineInterface, root: string): Promise<Pr[]> {
  const argv = ['pr', 'list', '--state', 'open', '--author', '@me', '--limit', '100', '--json', PR_FIELDS]
  for (const gh of ghPath ? [ghPath] : GH_CANDIDATES) {
    let run
    try {
      run = await $.process.run([gh, ...argv], { cwd: root, timeoutMs: 30_000 })
    } catch {
      continue
    }
    ghPath = gh
    if (run.exitCode !== 0) throw new Error(`gh in ${root}: ${run.stderr.trim().slice(0, 200)}`)
    return JSON.parse(run.stdout) as Pr[]
  }
  throw new Error('gh not found')
}

let linearServer: string | undefined

// A connector is called by its id, which differs per session, so it is looked up by name.
async function findLinear($: EngineInterface): Promise<string> {
  const { text } = await mcpJson($, 'ccd_connectors', 'session_connectors_status', {})
  const servers = (JSON.parse(text) as { servers?: { name: string; id?: string; status?: string }[] }).servers
  const found = servers?.find(s => s.name === 'Linear' && s.status === 'connected')
  if (!found) throw new Error('the Linear connector is not connected in this session')
  return found.id ?? found.name
}

// Resolves null when Linear answered with an error, such as an unknown issue key.
async function linear<T>($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<T | null> {
  linearServer ??= await findLinear($)
  const answer = await mcpJson($, linearServer, tool, args)
  return answer.isError ? null : (JSON.parse(answer.text) as T)
}

type LinearIssue = {
  id: string
  title?: string
  url?: string
  project?: string
  projectId?: string | null
  projectMilestone?: { name: string } | null
  statusType?: string
  updatedAt?: string
  relations?: { blocks?: { id: string }[]; blockedBy?: { id: string }[] }
}

// Which project a key belongs to; null for a key Linear does not know.
const projectOf = new Map<string, string | null>()
const edgesOf = new Map<string, { updatedAt: string; readAt: number; blocks: string[]; blockedBy: string[] }>()

// Reads every issue of the projects the given keys belong to, with what each open one blocks.
export async function fetchIssues($: EngineInterface, keys: string[], now: number): Promise<Map<string, Issue>> {
  await Promise.all(
    keys
      .filter(key => !projectOf.has(key))
      .map(async key => {
        const found = await linear<LinearIssue>($, 'get_issue', { id: key, fields: ['id', 'projectId'] })
        projectOf.set(key, found?.projectId ?? null)
      }),
  )
  const projects = new Set(keys.map(key => projectOf.get(key)).filter((id): id is string => !!id))

  const rows: LinearIssue[] = []
  for (const project of projects) {
    let cursor: string | undefined
    do {
      const page = await linear<{ issues: LinearIssue[]; hasNextPage?: boolean; cursor?: string }>(
        $,
        'list_issues',
        {
          project,
          limit: 250,
          ...(cursor ? { cursor } : {}),
          fields: ['id', 'title', 'url', 'project', 'projectMilestone', 'statusType', 'updatedAt'],
        },
      )
      rows.push(...(page?.issues ?? []))
      cursor = page?.hasNextPage ? page.cursor : undefined
    } while (cursor)
  }

  const isOpen = (row: LinearIssue) => !CLOSED.has(row.statusType ?? '')
  await Promise.all(
    rows.filter(isOpen).map(async row => {
      const had = edgesOf.get(row.id)
      if (had && had.updatedAt === row.updatedAt && now - had.readAt < RELATIONS_TTL_MS) return
      const full = await linear<LinearIssue>($, 'get_issue', { id: row.id, fields: ['id', 'relations'] })
      edgesOf.set(row.id, {
        updatedAt: row.updatedAt ?? '',
        readAt: now,
        blocks: full?.relations?.blocks?.map(r => r.id) ?? [],
        blockedBy: full?.relations?.blockedBy?.map(r => r.id) ?? [],
      })
    }),
  )

  const issues = new Map<string, Issue>()
  for (const row of rows) {
    issues.set(row.id, {
      id: row.id,
      title: row.title ?? row.id,
      url: row.url,
      milestone: row.projectMilestone?.name,
      project: row.project,
      isOpen: isOpen(row),
      blocks: [...(edgesOf.get(row.id)?.blocks ?? [])],
    })
  }
  // A closed issue's relations are not read, so its edges come from the open issues it blocks.
  for (const row of rows.filter(isOpen)) {
    for (const blocker of edgesOf.get(row.id)?.blockedBy ?? []) {
      const from = issues.get(blocker)
      if (from && !from.blocks.includes(row.id)) from.blocks.push(row.id)
    }
  }
  return issues
}
