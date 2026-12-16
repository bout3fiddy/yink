// DESIGN.md holds (the design system agents read before they design): it names every token of
// the palette and of type.css, and every kind of button, and names none that is gone. Every
// token is asked for somewhere, so the palette keeps nothing nobody uses. A token or a kind
// added to the code without a line in DESIGN.md fails here, so the page cannot fall behind.
// Its parts are Paper components named for their code: each part's export, or its class, must
// still be in the file the page names, so a renamed or removed part fails here too.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dir
const read = (name: string) => readFileSync(join(dir, name), 'utf8')
const design = readFileSync(join(dir, '..', '..', 'DESIGN.md'), 'utf8')

// The tokens a block declares at the top level of its first `:root {` rule.
function root_tokens(text: string): string[] {
  const at = text.indexOf(':root {')
  const body = text.slice(at, text.indexOf('\n}\n', at))
  return [...body.matchAll(/^ {2}(--[\w-]+):/gm)].map((match) => match[1]!)
}

const tokens = [...root_tokens(read('styles.css')), ...root_tokens(read('type.css'))]
const kinds = [...read('button.tsx').matchAll(/^\s+\| '([\w-]+)'$/gm)].map((match) => match[1]!)
const named = new Set([...design.matchAll(/`(--[\w-]+)`/g)].map((match) => match[1]!))

test('DESIGN.md names every token and every kind of button', () => {
  expect(tokens.length).toBeGreaterThan(60)
  expect(kinds).toContain('main')
  expect(tokens.filter((token) => !named.has(token))).toEqual([])
  expect(kinds.filter((kind) => !design.includes(`| \`${kind}\` |`))).toEqual([])
})

test('DESIGN.md names no token that is gone', () => {
  expect([...named].filter((token) => !tokens.includes(token))).toEqual([])
})

test('every token is asked for somewhere', () => {
  const code = readdirSync(dir)
    .filter((name) => /\.(css|tsx?)$/.test(name) && !name.includes('.test.'))
    .map((name) => read(name))
    .join('\n')
  expect(tokens.filter((token) => !new RegExp(`var\\(${token}[,)]`).test(code))).toEqual([])
})

// A line of the Parts table: `| Component | \`Name\` in \`file\` |`, names before the file.
function parts(): { names: string[]; file: string }[] {
  const table = design.slice(design.indexOf('## Parts'), design.indexOf('## Patterns'))
  return [...table.matchAll(/^\| \w+ \| (`.+) \|$/gm)].map((match) => {
    const quoted = [...match[1]!.matchAll(/`([^`]+)`/g)].map((each) => each[1]!)
    return { names: quoted.slice(0, -1), file: quoted.at(-1)! }
  })
}

const declares = (text: string, name: string) =>
  name.startsWith('.')
    ? text.includes(`${name} {`) || text.includes(`${name}:`) || text.includes(`${name}[`)
    : new RegExp(`export (function|const|class) ${name}\\b`).test(text)

test('every part DESIGN.md names is still in its file', () => {
  const listed = parts()
  expect(listed.length).toBeGreaterThan(15)
  const missing = listed.flatMap(({ names, file }) =>
    names.filter((name) => !declares(read(file), name)).map((name) => `${name} in ${file}`),
  )
  expect(missing).toEqual([])
})
