// Home must not wait for the canvas: it and all it imports stay apart from tldraw, which only
// late_pages.tsx brings. And every stylesheet of the app is in app_styles.ts, as one that came
// later with a board's scripts would win over the rest.
import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const here = import.meta.dir
const statement = /^(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm
const only_types = /^import\s+\{\s*(?:type\s+\w+(?:\s+as\s+\w+)?\s*,?\s*)+\}\s+from/

// What a module needs before it runs: its static imports of values.
function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  return [...text.matchAll(statement)]
    .filter((found) => !only_types.test(found[0]))
    .map((found) => found[1]!)
}

function resolved(from: string, name: string): string | null {
  const bare = join(dirname(from), name)
  return ['', '.ts', '.tsx'].map((end) => bare + end).find((path) => existsSync(path)) ?? null
}

test('Home and the app it starts in import nothing of the canvas', () => {
  const queue = [{ file: join(here, 'main_app.tsx'), chain: 'main_app.tsx' }]
  const seen = new Set(queue.map((one) => one.file))
  const found: string[] = []
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const name of imports(next.file)) {
      if (/^(?:tldraw|@tldraw\/)/.test(name) && !name.endsWith('?url')) {
        found.push(`${next.chain} > ${name}`)
      }
      if (!name.startsWith('.') || name.endsWith('.css')) continue

      const file = resolved(next.file, name)
      if (file === null || seen.has(file)) continue
      seen.add(file)
      queue.push({ file, chain: `${next.chain} > ${relative(here, file)}` })
    }
  }
  expect(seen.size).toBeGreaterThan(60)
  expect(found).toEqual([])
})

test('every stylesheet a script names is among the first, in one order', () => {
  const first = new Set(imports(join(here, 'app_styles.ts')))
  const missing = readdirSync(here)
    .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.') && !name.startsWith('demo_'))
    .flatMap((name) => imports(join(here, name)).filter((css) => css.endsWith('.css')))
    .filter((css) => !first.has(css))
  expect(missing).toEqual([])
})
