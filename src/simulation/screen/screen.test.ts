import { expect, test } from 'bun:test'
import path from 'node:path'

import { packs_make } from '../yink/install'
import { root } from '../yink/pack'
import { names_language, names_live } from './names'

// Asked for with `typeof` in a note or a text, and no name of the page.
const only_said = new Set(['MemberExpression'])

// Names the packed page asks for, since it may lack them, and does not make itself.
function names_asked(text: string): string[] {
  const known = new Set([...Object.getOwnPropertyNames(globalThis), ...names_language])
  const asked = new Set([...text.matchAll(/(?<![.\w$'"`-])typeof ([A-Za-z_$][\w$]*)/g)]
    .map(([, name]) => name!))
  return [...asked].filter((name) => {
    const plain = name.replace(/\$/g, '\\$')
    const made = new RegExp(`(?:var|let|const|function|class|[(,{:]) ?${plain}\\b(?!:)`)
    return !known.has(name) && !only_said.has(name) && !made.test(text)
  })
}

test('each name the page asks for is given or known to be missing', async () => {
  const { pack: { text }, names } = (await packs_make()).page
  const given = new Set([...names, ...names_live])
  expect(names_asked(text).filter((name) => !given.has(name))).toEqual([])
}, 30_000)

function log_of(seed: number): string {
  const main = path.join(root, 'src/simulation/main.ts')
  const { stdout } = Bun.spawnSync(['bun', main, '--seed', String(seed), '--steps', '30'])
  return stdout.toString()
}

const seeds_max = 15
test('a run with pages is the same again, to the last letter', () => {
  // Which seeds open a page changes with every step there is.
  for (let seed = 1; seed <= seeds_max; seed += 1) {
    const first = log_of(seed)
    if (!/, page \d+: /.test(first)) continue
    return expect(log_of(seed)).toBe(first)
  }
  throw new Error('some run opens a page')
}, 60_000)
