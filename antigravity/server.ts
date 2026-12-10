import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import { factsOf, parseBoard } from '../hooks/board.ts'
import { STALE_MS, issueKey, prKind, rank, repoRoot } from '../hooks/rank.ts'
import type { Issue, Pr, Session } from '../hooks/rank.ts'
import type { Board, Live, QueueSnapshot } from '../types/index.d.ts'
import { fetchConversations, fetchLinearIssues, fetchPrs, resolveGitRoot } from './sources.ts'
import { StateStore, resolveDataDir } from './store.ts'

const APP_URI = 'ui://chief-of-staff/board.html'

const BOARD_ITEM_ZOD = z.object({
  title: z.string().describe('What the item is, in plain words.'),
  why: z.string().optional().describe('One line: why it needs the user and what it unblocks.'),
  action: z
    .string()
    .optional()
    .describe('One or two words for what the user does: Answer, Merge, Decide, Do by hand.'),
  session: z.string().optional().describe('Id of the session or conversation the user should open, from the facts.'),
  pr: z.number().optional().describe('Pull request number, from the facts.'),
  issue: z.string().optional().describe('Tracker key such as ENG-380.'),
})

const BOARD_SECTION_ZOD = z.object({
  title: z.string(),
  items: z.array(BOARD_ITEM_ZOD),
})

type Collected = {
  sessions: Session[]
  prs: Pr[]
  issues: Map<string, Issue>
  snapshot: QueueSnapshot
  repos: string[]
  now: number
}

function loadAppHtml(): string {
  const override = process.env.CHIEF_OF_STAFF_APP_HTML?.trim()
  if (override && fs.existsSync(override)) {
    return fs.readFileSync(override, 'utf8')
  }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.join(here, 'board.html'),
    path.join(here, 'dist', 'board.html'),
  ]
  for (const file of candidates) {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
  }
  return '<!doctype html><html><body><p>Chief of staff UI bundle not found. Run npm run build:antigravity.</p></body></html>'
}

export async function collectFacts(
  store: StateStore,
  extraRepos: string[] = [],
  projectId?: string,
): Promise<Collected> {
  const now = Date.now()
  const errors: string[] = []

  const candidateDirs = new Set<string>([...store.read().repos, ...extraRepos])
  if (process.cwd()) candidateDirs.add(process.cwd())

  const resolvedRoots = new Set<string>()
  await Promise.all(
    [...candidateDirs].map(async dir => {
      const root = await resolveGitRoot(dir)
      if (root) resolvedRoots.add(repoRoot(root))
    }),
  )

  if (extraRepos.length > 0 && resolvedRoots.size > 0) {
    store.addRepos([...resolvedRoots])
  }

  const repos = [...resolvedRoots]
  const primaryCwd = repos[0] ?? process.cwd()

  const convResult = await fetchConversations(primaryCwd, now, projectId)
  if (convResult.error) errors.push(convResult.error)
  const sessions = convResult.sessions
  const fresh = sessions.filter(s => !s.isArchived && now - Date.parse(s.lastActivityAt) < STALE_MS)

  const prsByRepo = new Map<string, Pr[]>()
  await Promise.all(
    repos.map(async root => {
      try {
        prsByRepo.set(root, await fetchPrs(root))
      } catch (err) {
        if (!String(err).includes('not a git repository')) errors.push(String(err))
      }
    }),
  )

  const prs = [...prsByRepo.values()].flat()
  const titles = [...fresh.map(s => s.title), ...prs.map(pr => pr.title)]
  const keys = [...new Set(titles.map(issueKey).filter((key): key is string => Boolean(key)))]

  let issues = new Map<string, Issue>()
  try {
    issues = await fetchLinearIssues(keys, now)
  } catch (err) {
    errors.push(`Linear: ${String(err).slice(0, 200)}`)
  }

  const live: Live = { sessions: {}, prs: {}, issues: {} }
  for (const s of fresh) live.sessions[s.sessionId] = { state: s.state ?? 'idle', title: s.title, link: s.link }
  for (const pr of prs) live.prs[String(pr.number)] = { kind: prKind(pr) ?? 'draft', url: pr.url }
  for (const issue of issues.values()) live.issues[issue.id] = { isOpen: issue.isOpen, url: issue.url }

  const selfId = process.env.ANTIGRAVITY_CONVERSATION_ID?.trim() || 'self'
  const items = rank(sessions, prsByRepo, issues, selfId, now)

  const snapshot: QueueSnapshot = {
    items,
    live,
    updatedAt: now,
    errors,
    isLoading: false,
  }

  return { sessions: fresh, prs, issues, snapshot, repos, now }
}

export function formatFactsPayload(collected: Collected) {
  const { sessions, prs, issues, snapshot, repos, now } = collected
  const open = [...issues.values()].filter(i => i.isOpen)
  return {
    readAt: new Date(now).toISOString(),
    repos,
    errors: snapshot.errors,
    needsUser: snapshot.items.map(i => ({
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
  }
}

export function createServer(store: StateStore): McpServer {
  const server = new McpServer({
    name: 'chief-of-staff',
    version: '0.2.0',
  })

  server.registerResource(
    'chief-of-staff-board',
    APP_URI,
    {
      title: 'Chief of staff board',
      description: 'Interactive board ranking what needs the user next across sessions, open PRs, and Linear issues.',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: loadAppHtml(),
        },
      ],
    }),
  )

  server.registerTool(
    'facts',
    {
      title: 'Chief of staff facts',
      description:
        'Reads what is true right now across Antigravity conversations, open pull requests, and tracker issues: which sessions wait on the user, which PRs are green, red or running, which open issues block which, and a computed ranking of what needs the user. Returns JSON. Call it before every board write and before any reply about status; never answer from memory.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        repos: z
          .array(z.string())
          .optional()
          .describe('Optional git repository paths to query for open PRs. Remembered across refreshes.'),
        projectId: z
          .string()
          .optional()
          .describe('Optional Antigravity project ID to filter conversations.'),
      },
    },
    async args => {
      const collected = await collectFacts(store, args.repos ?? [], args.projectId)
      const payload = formatFactsPayload(collected)
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      }
    },
  )

  server.registerTool(
    'board',
    {
      title: 'Chief of staff board',
      description:
        'Opens or replaces the board the user reads in the Chief of staff pane. Call with project, headline, and sections to replace the whole board; call with empty input {} to open and view the current board. Put first what unblocks the most. Call facts first.',
      inputSchema: {
        project: z.string().optional().describe('Project name shown as the board title.'),
        headline: z
          .string()
          .optional()
          .describe('The one thing the user should do next and why, in one or two sentences.'),
        sections: z
          .array(BOARD_SECTION_ZOD)
          .optional()
          .describe('Groups in reading order, such as Answer, Merge, Decide, Do by hand, In progress.'),
        repos: z
          .array(z.string())
          .optional()
          .describe('Optional git repository paths to watch for open PRs.'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Chief of staff' },
            { type: 'global', title: 'Chief of staff' },
          ],
        },
      },
    },
    async args => {
      const isWrite = args.project !== undefined || args.headline !== undefined || args.sections !== undefined
      const collected = await collectFacts(store, args.repos ?? [])

      if (!isWrite) {
        const persisted = store.read()
        const viewPayload = {
          board: persisted.board,
          snapshot: collected.snapshot,
          repos: collected.repos,
        }
        const summary = persisted.board
          ? `Chief of staff board for ${persisted.board.project}: ${persisted.board.headline}`
          : 'Chief of staff board opened (no board written yet).'
        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: viewPayload,
        }
      }

      const parsed = parseBoard(args as unknown as Record<string, unknown>)
      if (typeof parsed === 'string') {
        return {
          isError: true,
          content: [{ type: 'text', text: parsed }],
        }
      }

      const saved: Board = {
        ...parsed,
        writer: process.env.ANTIGRAVITY_CONVERSATION_ID?.trim() || 'antigravity',
        writtenAt: collected.now,
        facts: factsOf(collected.snapshot.items),
      }
      store.saveBoard(saved)

      const rows = saved.sections.reduce((sum, s) => sum + s.items.length, 0)
      return {
        content: [{ type: 'text', text: `Board saved: ${rows} rows in ${saved.sections.length} sections.` }],
        structuredContent: {
          board: saved,
          snapshot: collected.snapshot,
          repos: collected.repos,
        },
      }
    },
  )

  server.registerTool(
    'get_state',
    {
      title: 'Refresh chief of staff board state',
      description: 'Fetches the current saved board and live snapshot for the Chief of staff UI.',
      annotations: { readOnlyHint: true },
      inputSchema: {},
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async () => {
      const collected = await collectFacts(store)
      const persisted = store.read()
      const viewPayload = {
        board: persisted.board,
        snapshot: collected.snapshot,
        repos: collected.repos,
      }
      return {
        content: [{ type: 'text', text: 'Refreshed board state.' }],
        structuredContent: viewPayload,
      }
    },
  )

  return server
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectRun) {
  const store = new StateStore(resolveDataDir(process.argv.slice(2)))
  const server = createServer(store)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}
