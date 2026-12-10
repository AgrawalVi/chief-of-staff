import { issueKey, repoRoot } from './rank.ts'
import type { Issue, Pr, Session } from './rank.ts'

// The session list names a session local_<id>; a session knows itself by the bare id.
export function isSame(listed: string, id: string): boolean {
  return listed === id || listed.endsWith(`_${id}`) || id.endsWith(`_${listed}`)
}

// The chief's session, when the list holds it, and every session started under it.
// A session never sees itself in the list, so the chief is matched through its children.
export function familyOf(sessions: Session[], chief: string): Session[] {
  const byId = new Map(sessions.map(s => [s.sessionId, s]))
  const isUnder = (s: Session): boolean => {
    const seen = new Set<string>()
    let parent = s.startedBy
    while (parent && !seen.has(parent)) {
      if (isSame(parent, chief)) return true
      seen.add(parent)
      parent = byId.get(parent)?.startedBy
    }
    return false
  }
  return sessions.filter(s => isSame(s.sessionId, chief) || isUnder(s))
}

// The open PRs that belong to a family: one of its sessions owns the PR, or the PR
// names an issue of a tracker project the family is working on.
export function prsOf(
  prsByRepo: Map<string, Pr[]>,
  family: Session[],
  issues: Map<string, Issue>,
): Map<string, Pr[]> {
  const projects = new Set(
    family.map(s => issues.get(issueKey(s.title) ?? '')?.project).filter((p): p is string => !!p),
  )
  const scoped = new Map<string, Pr[]>()
  for (const [root, prs] of prsByRepo) {
    const owned = new Set(
      family.filter(s => !s.sideChat && repoRoot(s.cwd) === root && s.prNumber !== undefined).map(s => s.prNumber),
    )
    const mine = prs.filter(pr => {
      const project = issues.get(issueKey(pr.title) ?? '')?.project
      return owned.has(pr.number) || (!!project && projects.has(project))
    })
    if (mine.length) scoped.set(root, mine)
  }
  return scoped
}

// Which chief's board a session shows: its own if it wrote one, else the one the user
// picked, else the one written last.
export function shownChief(
  boards: { writer: string; writtenAt: number }[],
  self: string,
  chosen: string | null,
): string | undefined {
  const own = boards.find(b => isSame(b.writer, self))
  if (own) return own.writer
  if (chosen && boards.some(b => b.writer === chosen)) return chosen
  return [...boards].sort((a, b) => b.writtenAt - a.writtenAt)[0]?.writer
}
