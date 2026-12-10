import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.join(root, 'antigravity', 'dist')
fs.mkdirSync(distDir, { recursive: true })

await build({
  entryPoints: [path.join(root, 'antigravity', 'server.ts')],
  outfile: path.join(distDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  tsconfigRaw: '{}',
  banner: {
    js: "import { createRequire as __cosCreateRequire } from 'node:module'; const require = __cosCreateRequire(import.meta.url);",
  },
})

const uiResult = await build({
  entryPoints: [path.join(root, 'antigravity', 'ui', 'app.ts')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  tsconfigRaw: '{}',
  minify: true,
})

const uiBundle = uiResult.outputFiles[0]?.text ?? ''
const template = fs.readFileSync(path.join(root, 'antigravity', 'ui', 'index.html'), 'utf8')
const html = template.replace('/*__APP_BUNDLE__*/', () => uiBundle)
fs.writeFileSync(path.join(distDir, 'board.html'), html, 'utf8')

console.log('Built antigravity/dist/server.mjs and antigravity/dist/board.html')
