import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

import { URGENT, stamp } from '../../hooks/board.ts'
import type { Board, BoardItem, QueueItem, QueueKind, QueueSnapshot, QueueView } from '../../types/index.d.ts'

const TITLE = 'Chief of staff'
const REFRESH_MS = 120_000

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

const TONE: Record<QueueKind, string> = {
  answer: 'warning',
  merge: 'success',
  failed: 'danger',
  review: 'info',
  read: 'subtle',
  conflict: 'warning',
  ci: 'danger',
  wait: 'subtle',
}

const NOTE_TONE: Record<string, string> = {
  permission: 'warning',
  error: 'danger',
  success: 'success',
  suggestion: 'info',
  warning: 'warning',
  merged: 'success',
  subtle: 'subtle',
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

type ViewPayload = {
  board: Board | null
  snapshot: QueueSnapshot
  repos?: string[]
}

const EMPTY_SNAPSHOT: QueueSnapshot = {
  items: [],
  live: { sessions: {}, prs: {}, issues: {} },
  updatedAt: 0,
  errors: [],
  isLoading: false,
}

let currentBoard: Board | null = null
let currentSnapshot: QueueSnapshot = EMPTY_SNAPSHOT
let activeView: QueueView = 'board'
let isRefreshing = false
let canSendMessage = false
let copiedId: string | null = null

const app = new App({ name: 'chief-of-staff', version: '0.2.0' }, {})

function ago(now: number, since: string | number): string {
  const ts = typeof since === 'number' ? since : Date.parse(since)
  const mins = Math.max(0, Math.round((now - ts) / 60_000))
  if (mins < 60) return `${mins}m`
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h`
  return `${Math.round(mins / 1440)}d`
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: { className?: string; text?: string },
  children?: (HTMLElement | string | null | undefined | false)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (attrs?.className) node.className = attrs.className
  if (attrs?.text !== undefined) node.textContent = attrs.text
  if (children) {
    for (const child of children) {
      if (!child) continue
      node.append(typeof child === 'string' ? document.createTextNode(child) : child)
    }
  }
  return node
}

function openHttpUrl(url: string) {
  if (!/^https?:\/\//i.test(url)) return
  void app.openLink({ url }).catch(() => {
    window.open(url, '_blank', 'noopener,noreferrer')
  })
}

function copySessionId(sessionId: string) {
  copiedId = sessionId
  render()
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(sessionId).catch(() => undefined)
  }
  window.setTimeout(() => {
    if (copiedId === sessionId) {
      copiedId = null
      render()
    }
  }, 1500)
}

function applyPayload(data: unknown) {
  if (!data || typeof data !== 'object') return
  const payload = data as Partial<ViewPayload>
  if ('board' in payload) currentBoard = payload.board ?? null
  if (payload.snapshot) currentSnapshot = payload.snapshot
  isRefreshing = false
  render()
}

async function refreshState() {
  if (isRefreshing) return
  isRefreshing = true
  render()
  try {
    const result = await app.callServerTool({ name: 'get_state', arguments: {} })
    if (result?.structuredContent) {
      applyPayload(result.structuredContent)
    } else {
      isRefreshing = false
      render()
    }
  } catch (err) {
    currentSnapshot = {
      ...currentSnapshot,
      errors: [...currentSnapshot.errors, `Refresh failed: ${String(err).slice(0, 140)}`],
    }
    isRefreshing = false
    render()
  }
}

async function requestRewrite() {
  if (!canSendMessage) return
  try {
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'Call facts and rewrite the Chief of staff board with what needs me next.',
        },
      ],
    })
  } catch {
    // Host declined or does not support message on this surface.
  }
}

function renderLinks(
  primary: boolean,
  to: { sessionId?: string; issueUrl?: string; issueId?: string; prUrl?: string; prNumber?: number },
): HTMLElement {
  const wrap = el('div', { className: 'links' })
  if (to.sessionId) {
    const label = copiedId === to.sessionId ? 'Copied ID' : `Session ${to.sessionId.slice(0, 8)}`
    const btn = el('button', {
      className: `link-btn${primary && !to.prUrl ? ' primary' : ''}`,
      text: label,
    })
    btn.title = `Copy conversation ID: ${to.sessionId}`
    btn.addEventListener('click', () => copySessionId(to.sessionId!))
    wrap.append(btn)
  }
  if (to.issueUrl) {
    const btn = el('button', { className: 'link-btn', text: to.issueId ?? 'Issue' })
    btn.addEventListener('click', () => openHttpUrl(to.issueUrl!))
    wrap.append(btn)
  }
  if (to.prUrl) {
    const btn = el('button', {
      className: `link-btn${primary ? ' primary' : ''}`,
      text: `PR #${to.prNumber}`,
    })
    btn.addEventListener('click', () => openHttpUrl(to.prUrl!))
    wrap.append(btn)
  }
  return wrap
}

function renderCard(opts: {
  chip?: { text: string; tone: string }
  title: string
  why?: string
  notes: { text: string; tone?: string }[]
  isDone: boolean
  links: HTMLElement
}): HTMLElement {
  const toneClass = opts.isDone ? 'done' : `tone-${opts.chip?.tone ?? 'subtle'}`
  const card = el('div', { className: `card ${toneClass}` })

  const head = el('div', { className: 'card-head' })
  if (opts.chip) {
    head.append(
      el('span', {
        className: `chip text-${opts.isDone ? 'subtle' : opts.chip.tone}`,
        text: opts.chip.text,
      }),
    )
  }
  head.append(el('span', { className: 'card-title', text: opts.title }))
  card.append(head)

  if (opts.why) {
    card.append(el('div', { className: 'card-why', text: opts.why }))
  }

  const notesEl = el('div', { className: 'notes' })
  for (const note of opts.notes) {
    notesEl.append(
      el('span', {
        className: `text-${note.tone ?? 'subtle'}`,
        text: note.text,
      }),
    )
  }
  card.append(el('div', { className: 'card-foot' }, [notesEl, opts.links]))
  return card
}

function renderBoardRow(item: BoardItem): HTMLElement {
  const checked = stamp(item, currentSnapshot.live)
  return renderCard({
    chip: item.action ? { text: item.action, tone: 'info' } : undefined,
    title: item.title,
    why: item.why,
    notes: checked.notes.map(n => ({ text: n.text, tone: NOTE_TONE[n.color ?? 'subtle'] ?? 'subtle' })),
    isDone: checked.isDone,
    links: renderLinks(!checked.isDone, {
      sessionId: item.session,
      issueUrl: checked.issueUrl,
      issueId: item.issue,
      prUrl: checked.prUrl,
      prNumber: item.pr,
    }),
  })
}

function renderQueueRow(item: QueueItem, now: number): HTMLElement {
  const sessionId = item.id.startsWith('s:') ? item.id.slice(2) : undefined
  return renderCard({
    chip: { text: LABEL[item.kind], tone: TONE[item.kind] },
    title: item.title,
    why: item.story === item.title ? undefined : item.story,
    notes: [
      {
        text: `waiting ${ago(now, item.waitingSince)}${item.unblocks ? ` · unblocks ${item.unblocks}` : ''}`,
      },
    ],
    isDone: false,
    links: renderLinks(URGENT.has(item.kind), {
      sessionId,
      issueUrl: item.issueUrl,
      issueId: item.issueId,
      prUrl: item.prUrl,
      prNumber: item.prNumber,
    }),
  })
}

function render() {
  const container = document.getElementById('app')
  if (!container) return
  container.innerHTML = ''

  const now = Date.now()
  const inView = (v: QueueView) => currentSnapshot.items.filter(i => VIEW_OF[i.kind] === v)
  const urgentCount = (v: QueueView) => inView(v).filter(i => URGENT.has(i.kind)).length

  const refreshBtn = el('button', {
    className: 'btn-ghost',
    text: isRefreshing
      ? 'Refreshing...'
      : currentSnapshot.updatedAt
        ? `Refresh · ${ago(now, currentSnapshot.updatedAt)}`
        : 'Refresh',
  })
  refreshBtn.disabled = isRefreshing
  refreshBtn.addEventListener('click', () => void refreshState())

  const headerActions = el('div', { className: 'header-actions' }, [refreshBtn])
  if (canSendMessage) {
    const rewriteBtn = el('button', { text: 'Ask chief to update' })
    rewriteBtn.addEventListener('click', () => void requestRewrite())
    headerActions.append(rewriteBtn)
  }

  const header = el('div', { className: 'header' }, [
    el('h1', { className: 'title', text: currentBoard?.project ?? TITLE }),
    headerActions,
  ])
  container.append(header)

  const makeTab = (v: QueueView, label: string, count?: number) => {
    const btn = el('button', { className: `tab${activeView === v ? ' active' : ''}`, text: label })
    if (count !== undefined && count > 0) {
      btn.append(el('span', { className: 'badge', text: String(count) }))
    }
    btn.addEventListener('click', () => {
      activeView = v
      render()
    })
    return btn
  }

  container.append(
    el('div', { className: 'tabs' }, [
      makeTab('board', 'Board'),
      makeTab('queue', 'Sessions', urgentCount('queue')),
      makeTab('merge', 'PRs', urgentCount('merge')),
    ]),
  )

  for (const err of currentSnapshot.errors) {
    container.append(el('div', { className: 'error-banner', text: err }))
  }

  if (activeView !== 'board') {
    const list = inView(activeView)
    if (!list.length) {
      container.append(
        el('div', {
          className: 'empty',
          text: activeView === 'queue' ? 'No session is waiting on you.' : 'No open PR needs you.',
        }),
      )
      return
    }
    for (const item of list) {
      container.append(renderQueueRow(item, now))
    }
    return
  }

  if (!currentBoard) {
    container.append(
      el('div', {
        className: 'empty',
        text: 'No board yet. Ask your chief of staff session to write it. Until then, Sessions and PRs show the raw feed.',
      }),
    )
    return
  }

  const stale = currentBoard.sections
    .flatMap(s => s.items)
    .filter(i => stamp(i, currentSnapshot.live).isDone).length

  container.append(
    el('div', { className: 'headline-card' }, [
      el('div', { className: 'headline-text', text: currentBoard.headline }),
      el('div', {
        className: 'caption',
        text: `Chief of staff · ${ago(now, currentBoard.writtenAt)} ago${stale ? ` · ${stale} done since` : ''}`,
      }),
    ]),
  )

  for (const section of currentBoard.sections) {
    if (!section.items.length) continue
    const secEl = el('div', { className: 'section' }, [
      el('div', {
        className: 'section-title',
        text: `${section.title} · ${section.items.length}`,
      }),
      ...section.items.map(renderBoardRow),
    ])
    container.append(secEl)
  }
}

app.ontoolinput = () => {
  isRefreshing = true
  render()
}

app.ontoolresult = result => {
  if (result?.structuredContent) {
    applyPayload(result.structuredContent)
  } else {
    isRefreshing = false
    render()
  }
}

app.onhostcontextchanged = ctx => {
  if (ctx.theme) applyDocumentTheme(ctx.theme)
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
}

async function boot() {
  await app.connect()
  const ctx = app.getHostContext()
  if (ctx?.theme) applyDocumentTheme(ctx.theme)
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
  canSendMessage = Boolean(app.getHostCapabilities()?.message)
  render()
  if (!currentSnapshot.updatedAt && !currentBoard) {
    void refreshState()
  }
  window.setInterval(() => void refreshState(), REFRESH_MS)
}

void boot()
