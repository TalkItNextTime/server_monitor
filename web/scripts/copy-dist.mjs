import { cpSync, mkdirSync, rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'dist')
const dest = join(root, '..', 'internal', 'webui', 'dist')

if (!existsSync(src)) {
  console.error('web/dist missing; run vite build first')
  process.exit(1)
}

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
cpSync(src, dest, { recursive: true })

// Marker for Go package discovery / debugging.
writeFileSync(join(dest, '.built'), new Date().toISOString() + '\n')

// Ensure index.html exists (vite always emits it).
const index = join(dest, 'index.html')
if (!existsSync(index)) {
  console.error('copied dist missing index.html')
  process.exit(1)
}
const html = readFileSync(index, 'utf8')
if (!html.includes('root')) {
  console.error('unexpected index.html content')
  process.exit(1)
}

console.log(`copied ${src} -> ${dest}`)
