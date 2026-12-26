// Who takes part in a run, and what each may see. The rules are said here once, in few words, and
// apart from Yink's own: what Yink allows is checked against them.

import type { Mark } from './marks'

export type PersonKind =
  // The one whose computer it is, on any device paired with it.
  | 'you'
  // Let in to one board, for a while.
  | 'guest'
  // On the same network, with no right to anything.
  | 'stranger'
  // A device that was paired and no longer is.
  | 'removed'
  // A page of another site, open in the computer's own browser.
  | 'foreign'
  // A program working on one board.
  | 'agent'

// A time in which a person had a right, by the server's clock.
export type Right = { readonly board: string | 'all'; readonly from_ms: number; until_ms: number }

export class Person {
  readonly rights: Right[] = []
  // Boards they hold a link to: it tells its name before they are let in.
  readonly links = new Set<string>()

  constructor(readonly name: string, readonly kind: PersonKind) {}

  // Gives a right from now on, or from when it was asked for: the answer may be on its way.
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

// What of a board a guest let in to it is shown: its drawing and what is on it, its name, and what
// people say to each other there. What passes between the person and the agents is not theirs.
const guest_kinds = new Set([
  'shape', 'page name', 'board name', 'people message', 'picture', 'owner name', 'person name',
])

// A guest may also suggest something to the agents. Only the person is shown it.
const guest_writes = new Set([...guest_kinds, 'guest suggestion'])

// Marks of the person's own that a request, sent again in another way, carried to who knows where.
export const anywhere = '*'

// Whether whoever wrote a mark had a right to write there. Guests write on the board they are in.
export function may_write({ author, board, at_ms, kind }: Mark): boolean {
  if (author.kind === 'you') return true
  if (author.kind === 'agent') return author.allowed(board, at_ms)
  return author.kind === 'guest' && guest_writes.has(kind) && author.allowed(board, at_ms)
}

// Whether a person may be sent a mark at a moment. Null when they may, or why not.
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
    // It is told whom it works for, wherever it works. `yink project-list` tells it all projects.
    if (['owner name', 'project name'].includes(mark.kind) || mark.board === anywhere) return null
    const shown = [mark.shown_on, ...mark.told_on ?? []]
      .some((board) => board !== undefined && reader.allowed(board, at_ms))
    return shown || reader.allowed(mark.board, at_ms) ? null : 'an agent of another board'
  }
  // What was sent while it was still paired was sent to the person.
  if (reader.kind === 'removed' && reader.allowed(mark.board, at_ms)) return null
  const who = { stranger: 'a stranger', removed: 'a device no longer paired',
    foreign: 'a page of another site' }
  return who[reader.kind]
}
