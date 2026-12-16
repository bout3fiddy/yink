// DESIGN.md holds (the design system agents read before they design): it names every token of
// the palette and of type.css, and every kind of button, and names none that is gone. Every
// token is asked for somewhere, so the palette keeps nothing nobody uses. A token or a kind
// added to the code without a line in DESIGN.md fails here, so the page cannot fall behind.
// Its parts are the Paper file's components, listed in design_components.json with what in the
// code draws each: a function, or a class. A part renamed or removed in the code fails here.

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

// design_components.json: each component of the Paper file and what in the code draws it.
type Part = { name: string; paper: string; file: string; draws: string[] }
const manifest = JSON.parse(read('design_components.json')) as { components: Part[] }

const declares = (text: string, name: string) =>
  name.startsWith('.')
    ? new RegExp(`\\${name}(?![\\w-])`).test(text)
    : new RegExp(`^(export )?(function|const|class) ${name}\\b`, 'm').test(text)

test('every Paper component names code that still draws it', () => {
  const parts = manifest.components
  expect(parts.length).toBeGreaterThan(25)
  const missing = parts.flatMap(({ name, file, draws }) => {
    if (draws.length === 0) return [`${name} names nothing in ${file}`]
    const text = read(file)
    return draws.filter((each) => !declares(text, each)).map((each) => `${each} in ${file}`)
  })
  expect(missing).toEqual([])
})

test('a Paper component is listed once, by a name and an id of its own', () => {
  const parts = manifest.components
  expect(new Set(parts.map((part) => part.name)).size).toBe(parts.length)
  expect(new Set(parts.map((part) => part.paper)).size).toBe(parts.length)
  const named = (part: Part) => /^[A-Z]\w+$/.test(part.name) && /^C\w+$/.test(part.paper)
  expect(parts.filter((part) => !named(part))).toEqual([])
})
