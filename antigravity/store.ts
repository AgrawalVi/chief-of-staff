import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Board } from '../types/index.d.ts'

export type PersistedState = {
  board: Board | null
  repos: string[]
}

const DEFAULT_STATE: PersistedState = {
  board: null,
  repos: [],
}

export function resolveDataDir(argv: string[]): string {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim()
      if (value && !value.includes('${')) return value
    }
  }
  const envDir = process.env.CHIEF_OF_STAFF_DATA_DIR?.trim()
  if (envDir) return envDir
  return path.join(os.homedir(), '.gemini', 'antigravity', 'chief-of-staff')
}

export class StateStore {
  private readonly filePath: string

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'state.json')
  }

  read(): PersistedState {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedState>
      return {
        board: parsed.board ?? null,
        repos: Array.isArray(parsed.repos)
          ? parsed.repos.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          : [],
      }
    } catch {
      return { ...DEFAULT_STATE, repos: [] }
    }
  }

  write(state: PersistedState): void {
    const dir = path.dirname(this.filePath)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    fs.renameSync(tmp, this.filePath)
  }

  saveBoard(board: Board): PersistedState {
    const current = this.read()
    const next: PersistedState = { ...current, board }
    this.write(next)
    return next
  }

  addRepos(repos: string[]): PersistedState {
    const current = this.read()
    const merged = [...new Set([...current.repos, ...repos.filter(Boolean)])]
    const next: PersistedState = { ...current, repos: merged }
    this.write(next)
    return next
  }
}
