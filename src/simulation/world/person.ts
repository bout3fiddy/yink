import type { Mark } from './marks'

export type PersonKind =
  | 'you'
  | 'guest'
  | 'stranger'
  | 'removed'
  | 'foreign'
  | 'agent'

export type Right = { readonly board: string | 'all'; readonly from_ms: number; until_ms: number }

export class Person {
  readonly rights: Right[] = []
  readonly links = new Set<string>()

  constructor(readonly name: string, readonly kind: PersonKind) {}

  allow(board: string | 'all', from_ms: number, until_ms = Infinity): Right {
    const right = { board, from_ms, until_ms }
    this.rights.push(right)
    return right
  }

  end(at_ms: number, board?: string): void {
    for (const right of this.rights) {
      if (board === undefined || right.board === board) {
        right.until_ms = Math.min(right.until_ms, at_ms)
      }
    }
  }

  allowed(board: string | null, at_ms: number): boolean {
    return this.rights.some((right) => (right.board === 'all' || right.board === board) &&
      right.from_ms <= at_ms && at_ms <= right.until_ms)
  }
}

const guest_kinds = new Set([
  'shape', 'page name', 'board name', 'people message', 'picture', 'owner name', 'person name',
])

const guest_writes = new Set([...guest_kinds, 'guest suggestion'])

export const anywhere = '*'

export function may_write({ author, board, at_ms, kind }: Mark): boolean {
  if (author.kind === 'you') return true
  if (author.kind === 'agent') return author.allowed(board, at_ms)
  return author.kind === 'guest' && guest_writes.has(kind) && author.allowed(board, at_ms)
}

export function refused(reader: Person, mark: Mark, at_ms: number): string | null {
  if (reader.kind === 'you' || mark.readers.has(reader)) return null
  if ([...mark.said_on ?? []].some((board) => reader.allowed(board, at_ms))) return null
  if (reader.kind === 'guest') {
    if (mark.kind === 'owner name' || mark.board === anywhere) return null
    if (mark.kind === 'board name' && reader.links.has(mark.board ?? '')) return null
    if (!reader.allowed(mark.board, at_ms)) return 'a guest not let in to that board'
    return guest_kinds.has(mark.kind) ? null : `a guest, who is not shown a ${mark.kind}`
  }
  if (reader.kind === 'agent') {
    if (['owner name', 'project name'].includes(mark.kind) || mark.board === anywhere) return null
    const shown = [mark.shown_on, ...mark.told_on ?? []]
      .some((board) => board !== undefined && reader.allowed(board, at_ms))
    return shown || reader.allowed(mark.board, at_ms) ? null : 'an agent of another board'
  }
  if (reader.kind === 'removed' && reader.allowed(mark.board, at_ms)) return null
  const who = { stranger: 'a stranger', removed: 'a device no longer paired',
    foreign: 'a page of another site' }
  return who[reader.kind]
}
