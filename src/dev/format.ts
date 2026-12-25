// `bun run format`: wraps each line longer than the style allows (src/tiger_style.test.ts), and
// touches nothing else. Prettier formats only the statement such a line is in: over the whole of
// Yink it would push a hundred functions past their limit. A long comment goes on in a line of
// its own. What cannot be wrapped, such as a long string, is named.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'

export const line_columns_max = 100

const src = path.resolve(import.meta.dir, '..')
// Board benchmarks and their fixtures are maintained code too.
const probes = '../tests/**/{latency*,board_latency*,paired_open*,phone_line,real_board,rtc*}.ts'

// The files whose lines are measured, by their path from src.
export function files_checked(): string[] {
  const globs = ['**/*.{ts,tsx,css}', probes].map((glob) => new Bun.Glob(glob))
  const files = globs.flatMap((glob) => [...glob.scanSync(src)])
  assert(files.length > 10, 'there are source files to check')
  return files.sort()
}

export function lines_long(text: string): number[] {
  return text.split('\n').flatMap((line, index) => (line.length > line_columns_max ? [index] : []))
}

// From the last long line up, so that the lines still to come keep their numbers.
export async function lines_wrap(filepath: string, text: string): Promise<string> {
  let wrapped = text
  for (const index of lines_long(text).reverse()) {
    const lines = wrapped.split('\n')
    const line = lines[index]!
    // One statement may have held several long lines, all wrapped with the last of them.
    if (line.length <= line_columns_max) continue
    if (/^\s*\/\//.test(line)) {
      lines.splice(index, 1, ...comment_wrap(line))
      wrapped = lines.join('\n')
      continue
    }
    const rangeStart = lines.slice(0, index).reduce((sum, one) => sum + one.length + 1, 0)
    const range = { rangeStart, rangeEnd: rangeStart + line.length }
    const style = { semi: false, singleQuote: true, printWidth: line_columns_max }
    wrapped = await prettier.format(wrapped, { filepath, ...style, ...range })
  }
  return wrapped
}

function comment_wrap(line: string): string[] {
  const lead = /^\s*\/\/\s*/.exec(line)![0]
  const wrapped: string[] = []
  let rest = line
  while (rest.length > line_columns_max) {
    const space = rest.lastIndexOf(' ', line_columns_max)
    if (space < lead.length) break
    wrapped.push(rest.slice(0, space))
    rest = lead + rest.slice(space + 1)
  }
  return [...wrapped, rest]
}

if (import.meta.main) {
  for (const file of files_checked()) {
    const full = path.join(src, file)
    const text = fs.readFileSync(full, 'utf8')
    if (lines_long(text).length === 0) continue
    const wrapped = file.endsWith('.css') ? text : await lines_wrap(full, text)
    if (wrapped !== text) fs.writeFileSync(full, wrapped)
    const left = lines_long(wrapped).map((index) => index + 1)
    console.log(`${file}: ${left.length === 0 ? 'wrapped' : `still too long: ${left.join(', ')}`}`)
  }
}
