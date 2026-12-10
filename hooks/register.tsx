import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BoardItem, QueueItem, QueueKind, QueueView } from '../types'
import { URGENT, stamp } from './board.ts'
import { EMPTY, facts, refresh, saveBoard } from './data.ts'

const PANE = 'chief-of-staff'
const TITLE = 'Chief of staff'
const REFRESH_MS = 120_000
// A registered tool's name is not in the engine's typed list, so it is matched by pattern.
const FACTS_TOOL = /^mcp__chief-of-staff__facts$/
const BOARD_TOOL = /^mcp__chief-of-staff__board$/

const LABEL: Record<QueueKind, string> = {
  answer: 'Answer',
  merge: 'Merge',
  failed: 'Failed',
  review: 'Review',
  read: 'Read',
  conflict: 'Conflict',
  ci: 'CI red',
  wait: 'CI running',
}

const COLOR: Record<QueueKind, string> = {
  answer: 'permission',
  merge: 'success',
  failed: 'error',
  review: 'suggestion',
  read: 'subtle',
  conflict: 'warning',
  ci: 'warning',
  wait: 'subtle',
}

const VIEW_OF: Record<QueueKind, QueueView> = {
  answer: 'queue',
  failed: 'queue',
  read: 'queue',
  merge: 'merge',
  review: 'merge',
  conflict: 'merge',
  ci: 'merge',
  wait: 'merge',
}

// The same values the data file writes; a file reads only the atoms it declares.
const snapshot = atom({ plugin: 'chief-of-staff', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-4' })
const board = atom({ plugin: 'chief-of-staff', key: 'board' } as const, null, { shape: 'board-1' })
// The chief whose board a session that is not a chief asked to see.
const chosen = atom({ plugin: 'chief-of-staff', key: 'chosen' } as const, null)
const view = atom({ plugin: 'chief-of-staff', key: 'view' } as const, 'board' as QueueView)
// Whether this session asked for the pane; until then the mod draws and polls nothing.
const isOn = atom({ plugin: 'chief-of-staff', key: 'isOn' } as const, false)

const ITEM_SCHEMA = {
  type: 'object',
  required: ['title'],
  properties: {
    title: { type: 'string', description: 'What the item is, in plain words.' },
    why: { type: 'string', description: 'One line: why it needs the user and what it unblocks.' },
    action: { type: 'string', description: 'One or two words for what the user does: Answer, Merge, Decide, Do by hand.' },
    session: { type: 'string', description: 'Id of the session the user should open, from the facts.' },
    pr: { type: 'number', description: 'Pull request number, from the facts.' },
    issue: { type: 'string', description: 'Tracker key such as ENG-380.' },
  },
}

function ago(now: number, since: string | number): string {
  const mins = Math.max(0, Math.round((now - (typeof since === 'number' ? since : Date.parse(since))) / 60_000))
  if (mins < 60) return `${mins}m`
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h`
  return `${Math.round(mins / 1440)}d`
}

async function openUrl($: EngineInterface, url: string) {
  await $.process.run(['open', url])
}

let isTicking = false

// Opens the pane and starts polling, for a session that asked for it.
async function start($: EngineInterface, focus?: true) {
  await update($, isOn, () => true)
  void $.ui.open({ id: PANE, title: TITLE, focus })
  void refresh($)
  if (isTicking) return
  isTicking = true
  $.clock.every(REFRESH_MS, () => void refresh($))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'chief-of-staff', description: 'Show the board of what needs you next' })
    await $.tool.register({
      name: 'facts',
      title: 'Chief of staff facts',
      description:
        'Reads what is true right now across the Claude sessions, open pull requests and tracker issues of the running project: which sessions wait on the user, which PRs are green, red or running, which open issues block which, and a computed ranking of what needs the user. Returns JSON. Call it before every board write and before any reply about status; never answer from memory.',
      whenToUse: 'A chief of staff session needs the current state of its sessions, PRs and issues.',
      isReadOnly: true,
    })
    await $.tool.register({
      name: 'board',
      title: 'Chief of staff board',
      description:
        'Replaces the whole board the user reads in the Chief of staff pane. You decide every row, its order and its wording. Put first what unblocks the most. Keep only what needs the user, plus at most one short section of what is in progress. Give each row the session, pr or issue it is about so the pane can open it and show its live state. Call mcp__chief-of-staff__facts first.',
      whenToUse: 'A chief of staff session updates what the user should do next.',
      inputSchema: {
        type: 'object',
        required: ['project', 'headline', 'sections'],
        properties: {
          project: { type: 'string', description: 'Project name shown as the board title.' },
          headline: { type: 'string', description: 'The one thing the user should do next and why, in one or two sentences.' },
          sections: {
            type: 'array',
            description: 'Groups in reading order, such as Answer, Merge, Decide, Do by hand, In progress.',
            items: {
              type: 'object',
              required: ['title', 'items'],
              properties: { title: { type: 'string' }, items: { type: 'array', items: ITEM_SCHEMA } },
            },
          },
        },
      },
    })
    // A reload forgets the timer but not that the session had the pane on.
    if (await read($, isOn)) await start($)
    return started
  })

  on('command.run', { command: 'chief-of-staff' }, async $ => {
    await start($, true)
    return { text: 'Chief of staff pane opened.' }
  })

  on('tool.call', { tool: FACTS_TOOL }, async $ => ({ result: await facts($) }))

  on('tool.call', { tool: BOARD_TOOL }, async ($, e) => {
    const saved = await saveBoard($, e as unknown as Record<string, unknown>)
    if (typeof saved === 'string') return { isError: true, result: saved }
    // The session that writes the board is the one that must hear when the facts move.
    await start($)
    const rows = saved.sections.reduce((sum, s) => sum + s.items.length, 0)
    return { result: `Board saved: ${rows} rows in ${saved.sections.length} sections.` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const held = await read($, board)
    const shown = await read($, view)
    const now = await $.clock.now()
    const inView = (v: QueueView) => snap.items.filter(i => VIEW_OF[i.kind] === v)
    const count = (v: QueueView) => inView(v).filter(i => URGENT.has(i.kind)).length

    const tab = (v: QueueView, name: string) => (
      <Button key={`tab-${v}`} plain dimColor={shown !== v} onPress={() => update($, view, () => v)}>
        {shown === v ? `[ ${name} ]` : name}
      </Button>
    )
    const links = (id: string, primary: boolean, to: { session?: string; issue?: string; issueId?: string; pr?: string; prNumber?: number }) => (
      <Box flexDirection="row" gap={2} flexShrink={0}>
        {to.session && (
          <Button key={`s-${id}`} plain dimColor={!primary} onPress={() => openUrl($, to.session!)}>
            Open session
          </Button>
        )}
        {to.issue && (
          <Button key={`i-${id}`} plain dimColor onPress={() => openUrl($, to.issue!)}>
            {to.issueId ?? 'Issue'}
          </Button>
        )}
        {to.pr && (
          <Button key={`p-${id}`} plain dimColor={!!to.session || !primary} onPress={() => openUrl($, to.pr!)}>
            {`PR #${to.prNumber}`}
          </Button>
        )}
      </Box>
    )
    const card = (
      id: string,
      chip: { text: string; color: string } | undefined,
      title: string,
      why: string | undefined,
      notes: { text: string; color?: string }[],
      isDone: boolean,
      foot: ReturnType<typeof links>,
    ) => (
      <Box key={id} flexDirection="column" borderStyle="round" borderColor={isDone ? 'subtle' : chip?.color ?? 'subtle'} borderDimColor paddingX={1}>
        <Box flexDirection="row" gap={1}>
          {chip && (
            <Box flexShrink={0}>
              <Text color={isDone ? 'subtle' : chip.color} weight="semibold">
                {chip.text}
              </Text>
            </Box>
          )}
          <Text weight="medium" dimColor={isDone} strikethrough={isDone} wrap="wrap" maxLines={2}>
            {title}
          </Text>
        </Box>
        {why && (
          <Text dimColor size="footnote" wrap="wrap" maxLines={3}>
            {why}
          </Text>
        )}
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Box flexDirection="row" gap={1}>
            {notes.map(note => (
              <Text size="caption" color={note.color ?? 'subtle'}>
                {note.text}
              </Text>
            ))}
          </Box>
          {foot}
        </Box>
      </Box>
    )
    const boardRow = (item: BoardItem, id: string) => {
      const now_ = stamp(item, snap.live)
      return card(
        id,
        item.action ? { text: item.action, color: 'claude' } : undefined,
        item.title,
        item.why,
        now_.notes,
        now_.isDone,
        links(id, !now_.isDone, { session: now_.sessionLink, issue: now_.issueUrl, issueId: item.issue, pr: now_.prUrl, prNumber: item.pr }),
      )
    }
    const queueRow = (item: QueueItem) =>
      card(
        item.id,
        { text: LABEL[item.kind], color: COLOR[item.kind] },
        item.title,
        item.story === item.title ? undefined : item.story,
        [{ text: `waiting ${ago(now, item.waitingSince)}${item.unblocks ? ` · unblocks ${item.unblocks}` : ''}` }],
        false,
        links(item.id, URGENT.has(item.kind), { session: item.sessionLink, issue: item.issueUrl, issueId: item.issueId, pr: item.prUrl, prNumber: item.prNumber }),
      )

    // A chief of staff always sees its own board; any other session picks among them.
    const picker =
      !snap.isOwn && snap.chiefs.length > 1 ? (
        <Box flexDirection="row" gap={2} flexWrap="wrap">
          {snap.chiefs.map(chief => (
            <Button
              key={`chief-${chief.writer}`}
              plain
              dimColor={chief.writer !== snap.shown}
              onPress={async () => {
                await update($, chosen, () => chief.writer)
                await refresh($)
              }}
            >
              {chief.writer === snap.shown ? `[ ${chief.project} ]` : chief.project}
            </Button>
          ))}
        </Box>
      ) : undefined

    const stale = held ? held.sections.flatMap(s => s.items).filter(i => stamp(i, snap.live).isDone).length : 0
    const body =
      shown !== 'board' ? (
        inView(shown).length ? (
          inView(shown).map(queueRow)
        ) : (
          <Text dimColor>{shown === 'queue' ? 'No session is waiting on you.' : 'No open PR needs you.'}</Text>
        )
      ) : !held ? (
        <Text dimColor wrap="wrap">
          No board yet. A chief of staff session writes it. Until then, Sessions and PRs show every session and PR on this machine.
        </Text>
      ) : (
        [
          <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
            <Text weight="semibold" wrap="wrap">
              {held.headline}
            </Text>
            <Text size="caption" dimColor>
              {`Chief of staff · ${ago(now, held.writtenAt)} ago${stale ? ` · ${stale} done since` : ''}`}
            </Text>
          </Box>,
          ...held.sections
            .filter(section => section.items.length)
            .map((section, at) => (
              <Box key={`sec-${at}`} flexDirection="column" gap={1}>
                <Text size="caption" weight="semibold" dimColor>
                  {`${section.title.toUpperCase()} · ${section.items.length}`}
                </Text>
                {section.items.map((item, row) => boardRow(item, `b-${at}-${row}`))}
              </Box>
            )),
        ]
      )

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text size="heading" weight="semibold" wrap="truncate-end">
            {held?.project ?? TITLE}
          </Text>
          <Button key="refresh" plain dimColor onPress={() => refresh($)}>
            {snap.isLoading ? 'Refreshing…' : snap.updatedAt ? `Refresh · ${ago(now, snap.updatedAt)}` : 'Loading…'}
          </Button>
        </Box>
        {picker}
        <Box flexDirection="row" gap={2}>
          {tab('board', 'Board')}
          {tab('queue', `Sessions ${count('queue')}`)}
          {tab('merge', `PRs ${count('merge')}`)}
        </Box>
        {snap.errors.map(err => (
          <Text color="error" size="caption" wrap="wrap" maxLines={2}>
            {err}
          </Text>
        ))}
        {body}
      </Box>
    )
  })
}
