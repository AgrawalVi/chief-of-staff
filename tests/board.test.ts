import { expect, test } from 'claude-code/testing'

import { factsOf, parseBoard, stamp } from '../core/board.ts'
import type { Live, QueueItem } from '../core/types.ts'

const live: Live = {
  sessions: { local_a: { state: 'needs_input', title: 'ENG-1', link: 'claude://a' } },
  prs: { '7': { kind: 'review', url: 'https://github.com/o/r/pull/7' } },
  issues: { 'ENG-1': { isOpen: true, url: 'https://linear.app/x/ENG-1' }, 'ENG-2': { isOpen: false } },
}

test('a board needs a project, a headline and titled rows', async () => {
  expect(parseBoard({ headline: 'h', sections: [] })).toContain('project')
  expect(parseBoard({ project: 'p', sections: [] })).toContain('headline')
  expect(parseBoard({ project: 'p', headline: 'h', sections: [{ title: 'Answer', items: [{ why: 'x' }] }] })).toContain('no title')

  const board = parseBoard({
    project: ' Beta launch ',
    headline: 'Answer ENG-1 first',
    sections: [{ title: 'Answer', items: [{ title: 'Pick the reserve size', session: 'a', pr: 7, issue: 'ENG-1', extra: 1 }] }],
  })

  expect(typeof board).toBe('object')
  if (typeof board === 'string') return
  expect(board.project).toBe('Beta launch')
  expect(board.sections[0]?.items[0]).toEqual({
    title: 'Pick the reserve size',
    why: undefined,
    action: undefined,
    session: 'a',
    pr: 7,
    issue: 'ENG-1',
  })
})

test('a row shows what is true now and where to open it', async () => {
  const row = stamp({ title: 't', session: 'a', pr: 7, issue: 'ENG-1' }, live)

  expect(row.notes.map(n => n.text)).toEqual(['waiting on you', 'CI green'])
  expect(row.isDone).toBe(false)
  expect(row.sessionLink).toBe('claude://a')
  expect(row.prUrl).toBe('https://github.com/o/r/pull/7')
  expect(row.issueUrl).toBe('https://linear.app/x/ENG-1')
})

test('a row whose PR is gone or whose issue is closed is done', async () => {
  expect(stamp({ title: 't', pr: 9 }, live).isDone).toBe(true)
  expect(stamp({ title: 't', issue: 'ENG-2' }, live).isDone).toBe(true)
  expect(stamp({ title: 't', session: 'gone' }, live).notes[0]?.text).toBe('session closed')
  expect(stamp({ title: 't' }, live)).toEqual({ notes: [], isDone: false, sessionLink: undefined, prUrl: undefined, issueUrl: undefined })
})

test('facts change only when what needs the user changes', async () => {
  const item = (over: Partial<QueueItem>): QueueItem => ({
    id: 's:a', kind: 'answer', title: 't', story: 's', score: 1, unblocks: 0, waitingSince: '2026-12-03T19:00:00Z', ...over,
  })
  const base = factsOf([item({}), item({ id: 'p:1', kind: 'wait' })])

  expect(factsOf([item({ score: 99, unblocks: 3 }), item({ id: 'p:1', kind: 'ci' })])).toBe(base)
  expect(factsOf([item({}), item({ id: 'p:1', kind: 'merge' })])).not.toBe(base)
})
