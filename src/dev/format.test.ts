import { expect, test } from 'bun:test'
import { line_columns_max, lines_long, lines_wrap } from './format'

const wrap = (text: string) => lines_wrap('one.test.ts', text)

test('only the statement with the long line is wrapped', async () => {
  const kept = 'const odd = { a: 1,\n  b: 2 };\n'
  const long =
    '  const gone = mod.gone as (ask: Ask, joined: readonly { id: string; label: string }[], ' +
    'more: readonly string[]) => boolean\n'
  const wrapped = await wrap(`${kept}test('a', () => {\n${long}  const c = {a:1}\n})\n`)

  expect(lines_long(wrapped)).toEqual([])
  expect(wrapped.startsWith(kept)).toBe(true)
  expect(wrapped).toContain('  const gone = mod.gone as (\n    ask: Ask,\n')
  expect(wrapped.endsWith('  const c = {a:1}\n})\n')).toBe(true)
})

test('a long comment goes on in the next line and loses no word', async () => {
  const words = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ')
  const wrapped = await wrap(`  // ${words}\nconst a = 1\n`)
  const lines = wrapped.trimEnd().split('\n')

  expect(lines_long(wrapped)).toEqual([])
  expect(lines.pop()).toBe('const a = 1')
  expect(lines.length).toBeGreaterThan(1)
  expect(lines.map((line) => line.replace('  // ', '')).join(' ')).toBe(words)
})

test('what has no place to break stays, and a second run changes nothing', async () => {
  const solid = 'x'.repeat(line_columns_max)
  const text = `// ${solid}\nconst a = '${solid}'\n`
  const wrapped = await wrap(text)

  expect(lines_long(wrapped).length).toBe(2)
  expect(await wrap(wrapped)).toBe(wrapped)
})
