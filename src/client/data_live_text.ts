// The words of the live widgets: clocks, and code told apart by its own words.

import { assert } from '../shared/assert'

export function clock_text(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  assert(Number.isFinite(seconds), 'a clock has a time')
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  const minutes = Math.floor(seconds / 60)
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

export type CodePiece = {
  readonly text: string
  readonly kind: '' | 'keyword' | 'string' | 'literal' | 'comment'
}

const keywords = new Set(
  (
    'as async await break case catch class const continue default delete do else export ' +
    'extends false finally for from function if import in instanceof interface let new ' +
    'null of readonly return static switch this throw true try type typeof undefined var ' +
    'void while yield'
  ).split(' '),
)
const comment_words = /\/\/.*$|^\s*\*.*$|\/\*.*?(?:\*\/|$)/
const string_words = /'(?:[^'\\]|\\.)*'?|"(?:[^"\\]|\\.)*"?|`(?:[^`\\]|\\.)*`?/
const pattern = new RegExp(
  `(${comment_words.source})|(${string_words.source})|\\b(\\d[\\d_.]*)\\b|\\b([a-z]+)\\b`,
  'g',
)

// One line at a time and by eye alone: a string that runs over lines is told apart only where
// it opens. The words are never changed.
export function code_pieces(line: string): CodePiece[] {
  const pieces: CodePiece[] = []
  let last = 0
  const put = (text: string, kind: CodePiece['kind']) => {
    if (text !== '') pieces.push({ text, kind })
  }
  for (const match of line.matchAll(pattern)) {
    const [text, comment, string, number, word] = match
    const kind = comment
      ? 'comment'
      : string
        ? 'string'
        : number
          ? 'literal'
          : word && keywords.has(word)
            ? 'keyword'
            : ''
    if (kind === '') continue
    put(line.slice(last, match.index), '')
    put(text, kind)
    last = match.index + text.length
  }
  put(line.slice(last), '')
  assert(pieces.map((piece) => piece.text).join('') === line, 'colouring keeps every letter')
  return pieces
}

// Each stretch of code between headings starts at the left edge, its own inner steps kept.
export function dedented(rows: readonly { readonly text: string; readonly head: boolean }[]) {
  const texts = rows.map((row) => row.text.replaceAll('\t', '  '))
  let from = 0
  for (let k = 0; k <= rows.length; k += 1) {
    if (k < rows.length && !rows[k]!.head) continue
    const filled = texts.slice(from, k).filter((text) => text.trim() !== '')
    const depth = Math.min(...filled.map((text) => text.length - text.trimStart().length))
    for (let at = from; at < k; at += 1)
      texts[at] = texts[at]!.slice(Number.isFinite(depth) ? depth : 0)
    from = k + 1
  }
  assert(texts.length === rows.length, 'a text for every row')
  return texts
}
