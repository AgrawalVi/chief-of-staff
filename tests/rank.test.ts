import { expect, test } from 'claude-code/testing'

import { checks, rank } from '../hooks/rank.ts'
import type { Issue, Pr, Session } from '../hooks/rank.ts'

const NOW = Date.parse('2026-12-03T20:00:00Z')
const AN_HOUR_AGO = '2026-12-03T19:00:00Z'

const session = (over: Partial<Session>): Session => ({
  sessionId: 'local_x',
  title: 'x',
  cwd: '/repo',
  lastActivityAt: AN_HOUR_AGO,
  link: 'claude://x',
  ...over,
})

const pr = (over: Partial<Pr>): Pr => ({
  number: 1,
  title: 'pr',
  url: 'https://github.com/o/r/pull/1',
  isDraft: false,
  reviewDecision: '',
  mergeable: 'MERGEABLE',
  headRefName: 'feat',
  baseRefName: 'main',
  statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
  updatedAt: AN_HOUR_AGO,
  ...over,
})

test('a scoping session with waiting children outranks a lone review', async () => {
  const sessions = [
    session({ sessionId: 'local_root', title: 'Search integration' }),
    session({ sessionId: 'local_scope', title: 'Scope D', startedBy: 'local_root', state: 'needs_input' }),
    session({ sessionId: 'local_a', startedBy: 'local_scope', state: 'working' }),
    session({ sessionId: 'local_b', startedBy: 'local_scope', prState: 'OPEN', prNumber: 7, cwd: '/repo/.claude/worktrees/b' }),
  ]
  const prs = new Map([['/repo', [pr({ number: 7 }), pr({ number: 9, headRefName: 'other' })]]])

  const items = rank(sessions, prs, new Map(), 'self', NOW)

  expect(items[0]?.title).toBe('Scope D')
  expect(items[0]?.unblocks).toBe(2)
  expect(items[0]?.story).toBe('Search integration')
  const seven = items.find(i => i.prNumber === 7 && i.kind === 'review')
  expect(seven?.story).toBe('Search integration')
  expect(seven?.sessionLink).toBe('claude://x')
})

test('a PR others stack on outranks one nothing waits for', async () => {
  const prs = new Map([
    [
      '/repo',
      [
        pr({ number: 1, headRefName: 'base-pr' }),
        pr({ number: 2, headRefName: 'mid', baseRefName: 'base-pr' }),
        pr({ number: 3, headRefName: 'top', baseRefName: 'mid' }),
        pr({ number: 4, headRefName: 'lone' }),
      ],
    ],
  ])

  const items = rank([], prs, new Map(), 'self', NOW)

  expect(items[0]?.prNumber).toBe(1)
  expect(items[0]?.unblocks).toBe(2)
  expect(items.at(-1)?.unblocks).toBe(0)
})

test('approved green PRs ask to merge, pending CI and drafts stay out', async () => {
  const prs = new Map([
    [
      '/repo',
      [
        pr({ number: 1, reviewDecision: 'APPROVED' }),
        pr({ number: 2, statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: '' }] }),
        pr({ number: 3, isDraft: true }),
        pr({ number: 4, statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] }),
      ],
    ],
  ])

  const items = rank([], prs, new Map(), 'self', NOW)

  expect(items.map(i => `${i.prNumber}:${i.kind}`)).toEqual(['1:merge', '4:ci', '2:wait'])
  expect(checks(pr({ statusCheckRollup: [{ state: 'PENDING' }] }))).toBe('pending')
})

test('archived, stale and own sessions are left out', async () => {
  const sessions = [
    session({ sessionId: 'local_old', state: 'needs_input', lastActivityAt: '2026-10-01T00:00:00Z' }),
    session({ sessionId: 'local_gone', state: 'needs_input', isArchived: true }),
    session({ sessionId: 'local_self', state: 'needs_input' }),
  ]

  expect(rank(sessions, new Map(), new Map(), 'self', NOW)).toEqual([])
})

const issue = (over: Partial<Issue>): Issue => ({ id: 'ENG-1', title: 'i', isOpen: true, blocks: [], ...over })

test('an item whose issue blocks open issues outranks one that blocks none', async () => {
  const issues = new Map(
    [
      issue({ id: 'ENG-1', milestone: 'Billing', url: 'https://linear.app/x/ENG-1', blocks: ['ENG-2', 'ENG-4'] }),
      issue({ id: 'ENG-2', blocks: ['ENG-3'] }),
      issue({ id: 'ENG-3' }),
      issue({ id: 'ENG-4', isOpen: false }),
      issue({ id: 'ENG-9' }),
    ].map(i => [i.id, i]),
  )
  const sessions = [
    session({ sessionId: 'local_lead', title: 'Drive milestone' }),
    session({ sessionId: 'local_a', title: 'ENG-9: lone', startedBy: 'local_lead', state: 'needs_input' }),
    session({ sessionId: 'local_b', title: 'ENG-1: base', startedBy: 'local_lead', state: 'needs_input' }),
    session({ sessionId: 'local_c', title: 'ENG-2: next', startedBy: 'local_b', state: 'working' }),
  ]
  const prs = new Map([['/repo', [pr({ number: 5, title: 'feat: base (ENG-1)' })]]])

  const items = rank(sessions, prs, issues, 'self', NOW)

  expect(items[0]?.title).toBe('ENG-1: base')
  // ENG-2 and ENG-3 wait; closed ENG-4 does not; the child on ENG-2 is not counted twice.
  expect(items[0]?.unblocks).toBe(2)
  expect(items[0]?.story).toBe('Billing')
  expect(items[0]?.issueUrl).toBe('https://linear.app/x/ENG-1')
  expect(items.find(i => i.prNumber === 5)?.unblocks).toBe(2)
  expect(items.find(i => i.title === 'ENG-9: lone')?.unblocks).toBe(0)
})

test('an old open PR no live session owns stays out', async () => {
  const sessions = [session({ sessionId: 'local_o', prState: 'OPEN', prNumber: 2 })]
  const prs = new Map([
    ['/repo', [pr({ number: 1, updatedAt: '2026-11-20T00:00:00Z' }), pr({ number: 2, updatedAt: '2026-11-20T00:00:00Z' })]],
  ])

  expect(rank(sessions, prs, new Map(), 'self', NOW).map(i => i.prNumber)).toEqual([2])
})
