import { expect, test } from 'claude-code/testing'

import type { Issue, Pr, Session } from '../hooks/rank.ts'
import { familyOf, isSame, prsOf, shownChief } from '../hooks/scope.ts'

const session = (id: string, startedBy?: string, more: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, cwd: '/repo', lastActivityAt: '2026-12-10T00:00:00Z', startedBy, ...more }) as Session

test('a listed id matches the bare id a session knows itself by', () => {
  expect(isSame('local_abc', 'abc')).toBe(true)
  expect(isSame('local_abc', 'local_abd')).toBe(false)
})

test('a family is the chief and everything started under it, at any depth', () => {
  const sessions = [
    session('local_chief'),
    session('local_lead', 'local_chief'),
    session('local_worker', 'local_lead'),
    session('local_other'),
    session('local_stray', 'local_other'),
  ]
  expect(familyOf(sessions, 'chief').map(s => s.sessionId)).toEqual(['local_chief', 'local_lead', 'local_worker'])
})

test('a family is found when the chief is missing from the list', () => {
  const sessions = [session('local_lead', 'local_chief'), session('local_worker', 'local_lead')]
  expect(familyOf(sessions, 'chief')).toHaveLength(2)
})

test('a PR belongs to a family by its owning session or its tracker project', () => {
  const issue = (id: string, project: string): Issue => ({ id, title: id, project, isOpen: true, blocks: [] })
  const issues = new Map([
    ['AA-1', issue('AA-1', 'one')],
    ['AA-2', issue('AA-2', 'one')],
    ['BB-1', issue('BB-1', 'two')],
  ])
  const pr = (number: number, title: string) => ({ number, title }) as Pr
  const prs = new Map([['/repo', [pr(1, 'AA-2: by project'), pr(2, 'BB-1: other chief'), pr(3, 'owned, no issue')]]])
  const family = [session('local_w', 'local_chief', { title: 'AA-1: work', prNumber: 3 })]
  expect(prsOf(prs, family, issues).get('/repo')?.map(p => p.number)).toEqual([1, 3])
})

test('a chief sees its own board, others see their pick or the newest', () => {
  const boards = [
    { writer: 'a', writtenAt: 1 },
    { writer: 'b', writtenAt: 2 },
  ]
  expect(shownChief(boards, 'local_a', 'b')).toBe('a')
  expect(shownChief(boards, 'x', 'a')).toBe('a')
  expect(shownChief(boards, 'x', 'gone')).toBe('b')
  expect(shownChief([], 'x', null)).toBeUndefined()
})
