import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER_PATH = path.join(ROOT, 'antigravity', 'dist', 'server.mjs')
const BOARD_HTML_PATH = path.join(ROOT, 'antigravity', 'dist', 'board.html')

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cos-agy-test-'))
}

async function withClient(dataDir, fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, `--data-dir=${dataDir}`],
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
    },
  })
  const client = new Client({ name: 'test-client', version: '0.1.0' })
  await client.connect(transport)
  try {
    return await fn(client)
  } finally {
    await client.close()
  }
}

test('built artifacts exist and board HTML is self-contained', () => {
  assert.equal(fs.existsSync(SERVER_PATH), true, 'server.mjs should exist')
  assert.equal(fs.existsSync(BOARD_HTML_PATH), true, 'board.html should exist')
  const html = fs.readFileSync(BOARD_HTML_PATH, 'utf8')
  assert.ok(html.includes('<!doctype html>'))
  assert.ok(!html.includes('/*__APP_BUNDLE__*/'), 'UI bundle placeholder should be replaced')
  assert.ok(html.length < 10 * 1024 * 1024, 'HTML must stay under 10 MiB MCP App limit')
})

test('MCP server exposes facts, board with aux_pane/global entrypoints, app-only get_state, and UI resource', async () => {
  const dataDir = makeTempDir()
  try {
    await withClient(dataDir, async client => {
      const { tools } = await client.listTools()
      const byName = new Map(tools.map(t => [t.name, t]))

      assert.ok(byName.has('facts'), 'facts tool must be registered')
      assert.ok(byName.has('board'), 'board tool must be registered')
      assert.ok(byName.has('get_state'), 'get_state tool must be registered')

      const boardTool = byName.get('board')
      assert.equal(boardTool._meta?.ui?.resourceUri, 'ui://chief-of-staff/board.html')
      const entrypoints = boardTool._meta?.['com.google.antigravity/ui']?.entrypoints ?? []
      assert.deepEqual(
        entrypoints.map(e => e.type),
        ['aux_pane', 'global'],
      )

      const getStateTool = byName.get('get_state')
      assert.deepEqual(getStateTool._meta?.ui?.visibility, ['app'])

      const { resources } = await client.listResources()
      const uiRes = resources.find(r => r.uri === 'ui://chief-of-staff/board.html')
      assert.ok(uiRes, 'UI resource must be listed')
      assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app')

      const readRes = await client.readResource({ uri: 'ui://chief-of-staff/board.html' })
      assert.equal(readRes.contents[0]?.mimeType, 'text/html;profile=mcp-app')
      assert.ok((readRes.contents[0]?.text ?? '').includes('Chief of staff'))
    })
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('board tool supports empty open, write with validation, and persistence across restarts', async () => {
  const dataDir = makeTempDir()
  try {
    await withClient(dataDir, async client => {
      const initial = await client.callTool({ name: 'board', arguments: {} })
      assert.equal(initial.isError, undefined)
      assert.equal(initial.structuredContent.board, null)

      const invalid = await client.callTool({
        name: 'board',
        arguments: { project: 'Demo', sections: [] },
      })
      assert.equal(invalid.isError, true)
      assert.ok(invalid.content[0].text.includes('headline'))

      const written = await client.callTool({
        name: 'board',
        arguments: {
          project: 'Beta launch',
          headline: 'Answer ENG-1 first to unblock milestone 2.',
          sections: [
            {
              title: 'Answer',
              items: [
                {
                  title: 'Choose cache TTL',
                  why: 'Blocks ENG-2 and ENG-3',
                  action: 'Answer',
                  issue: 'ENG-1',
                  pr: 42,
                },
              ],
            },
          ],
        },
      })
      assert.equal(written.isError, undefined)
      assert.equal(written.content[0].text, 'Board saved: 1 rows in 1 sections.')
      assert.equal(written.structuredContent.board.project, 'Beta launch')
    })

    await withClient(dataDir, async client => {
      const reloaded = await client.callTool({ name: 'get_state', arguments: {} })
      assert.equal(reloaded.isError, undefined)
      assert.equal(reloaded.structuredContent.board.project, 'Beta launch')
      assert.equal(reloaded.structuredContent.board.sections[0].items[0].pr, 42)
    })
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('facts tool returns structured JSON without crashing when Antigravity LS and Linear are absent', async () => {
  const dataDir = makeTempDir()
  try {
    await withClient(dataDir, async client => {
      const res = await client.callTool({ name: 'facts', arguments: {} })
      assert.equal(res.isError, undefined)
      const parsed = JSON.parse(res.content[0].text)
      assert.ok(typeof parsed.readAt === 'string')
      assert.ok(Array.isArray(parsed.needsUser))
      assert.ok(Array.isArray(parsed.sessions))
      assert.ok(Array.isArray(parsed.prs))
      assert.ok(Array.isArray(parsed.openIssues))
    })
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
