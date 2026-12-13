// What the app says has no dot separators (DESIGN.md, Words): parts are joined as a person says
// them, with a comma or a word. A "·" in any string or JSX text of the client or shared code
// fails here; a comment may hold one, since nobody sees it.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

const dot = '·'
const dirs = [import.meta.dir, join(import.meta.dir, '..', 'shared')]
const files = dirs.flatMap((dir) =>
  readdirSync(dir)
    .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.'))
    .map((name) => join(dir, name)),
)

// Each string, template part and JSX text of a file that holds the dot, with its line.
function dotted(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const pending: ts.Node[] = [source]
  while (pending.length > 0) {
    const node = pending.pop()!
    const said =
      ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)
    if (said && node.text.includes(dot)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      found.push(`${relative(join(import.meta.dir, '..'), file)}:${line} ${node.text.trim()}`)
    }
    node.forEachChild((child) => {
      pending.push(child)
    })
  }
  return found
}

test('nothing the app says is joined by a dot', () => {
  expect(files.length).toBeGreaterThan(100)
  expect(files.flatMap(dotted)).toEqual([])
})
