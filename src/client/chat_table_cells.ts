// A Markdown table's lines as cells of words. Pure and bounded, like the rest of the markup.

import { assert } from '../shared/assert'

export type Align = 'left' | 'center' | 'right' | null

export type TableCells = {
  readonly head: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly align: readonly Align[]
}

// More columns than this are not read as a table: the lines stay as written.
export const table_columns_max = 24

const break_pattern = /^<br ?\/?>/i
const rule_pattern = /^ *\|?(?: *:?-+:? *\|)+ *(?::?-+:? *)?$/

// A table opens with a row that starts with a bar, over the rule of dashes under its head.
export function table_starts(lines: readonly string[], start: number): boolean {
  const head = lines[start] ?? ''
  const rule = lines[start + 1] ?? ''
  return head.trimStart().startsWith('|') && rule.includes('|') && rule_pattern.test(rule)
}

export function table_end(lines: readonly string[], start: number): number {
  let index = start

  while (index < lines.length && (lines[index] ?? '').trimStart().startsWith('|')) index += 1

  assert(index >= start + 2, 'a table has a head and a rule')
  return index
}

// Every row is as wide as the widest: a short row is filled out, and no cell is dropped.
export function table_cells(lines: readonly string[]): TableCells | null {
  assert(lines.length >= 2, 'a table has a head and a rule')
  const [head = [], rule = [], ...rows] = lines.map(row_cells)
  const width = Math.max(head.length, ...rows.map((row) => row.length))

  if (width > table_columns_max) return null

  const filled = (row: readonly string[]) =>
    Array.from({ length: width }, (_, column) => row[column] ?? '')
  return { head: filled(head), rows: rows.map(filled), align: filled(rule).map(align_of) }
}

function align_of(mark: string): Align {
  const left = mark.startsWith(':')
  const right = mark.endsWith(':')

  if (left && right) return 'center'

  if (right) return 'right'

  return left ? 'left' : null
}

// The cells between a row's bars. A bar written `\|`, or inside `code`, is part of its cell.
export function row_cells(line: string): string[] {
  const text = line.trim().replace(/^\|/, '')
  const cells: string[] = []
  let cell = ''
  let index = 0
  // The run of backticks that would close the code a bar stands in, or none outside code.
  let code = ''

  while (index < text.length) {
    const char = text[index]

    if (char === '\\' && text[index + 1] === '|') {
      cell += '|'
      index += 2
    } else if (char === '`') {
      let end = index
      while (text[end] === '`') end += 1
      const run = text.slice(index, end)

      if (code === run) code = ''
      else if (code === '' && text.includes(run, end)) code = run

      cell += run
      index = end
    } else if (char === '<' && code === '' && break_pattern.test(text.slice(index, index + 6))) {
      // `<br>` is how a cell is given a second line.
      cell += '\n'
      index = text.indexOf('>', index) + 1
    } else if (char === '|' && code === '') {
      cells.push(cell.trim())
      cell = ''
      index += 1
    } else {
      cell += char
      index += 1
    }
  }

  // What follows the last bar is a cell only if it holds words: the closing bar adds none.
  if (cell.trim() !== '') cells.push(cell.trim())

  return cells
}
