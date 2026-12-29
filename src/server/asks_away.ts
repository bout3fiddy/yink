// What agents asked agents of other boards, by the board of the asker. A question waits in the
// journal of the board asked, which alone keeps it; this reads those journals as they are read
// or committed, so the asker's board shows it too. Nothing here is saved: it is made anew.

import { assert } from '../shared/assert'
import { listening_key } from '../shared/board_chat'
import { events_count_max, type BoardEvent } from '../shared/whiteboard'

export type AskAway = { readonly board: string; readonly event: BoardEvent }

export class AsksAway {
  private readonly asked = new Map<string, readonly BoardEvent[]>()

  // A journal as it stands now. Returns the boards whose agents' questions there changed.
  note(board: string, events: readonly BoardEvent[]): string[] {
    assert(events.length <= events_count_max, 'a journal noted is bounded')
    const before = this.asked.get(board) ?? []
    const now = events.filter((event) => event.asked?.board !== undefined)

    if (before.length === 0 && now.length === 0) return []

    if (now.length === 0) this.asked.delete(board)
    else this.asked.set(board, now)

    const askers = new Set([...before, ...now].map((event) => event.asked!.board!))
    const from = (list: readonly BoardEvent[], asker: string) =>
      asks_key(list.filter((event) => event.asked!.board === asker))
    const changed = [...askers].filter((asker) => from(before, asker) !== from(now, asker))
    assert(!changed.includes(board), 'a board asks its own agents in its own journal')
    return changed
  }

  // The questions of one board's agents, oldest first, of the boards still listed.
  of(asker: string, listed: (board: string) => boolean): AskAway[] {
    const found: AskAway[] = []

    for (const [board, events] of this.asked) {
      if (!listed(board)) {
        this.asked.delete(board)
        continue
      }

      for (const event of events) if (event.asked!.board === asker) found.push({ board, event })
    }

    found.sort((a, b) =>
      a.event.created_at_ms - b.event.created_at_ms || (a.event.id < b.event.id ? -1 : 1))
    const shown = found.slice(-events_count_max)
    assert(shown.length <= events_count_max, 'as many are shown as one board holds')
    assert(shown.every(({ board }) => board !== asker), 'each was asked on another board')
    return shown
  }
}

// Changes when a question is asked, taken, answered or let go: a reader holds it, as it does the
// key of who is listening, and is behind when it differs.
export function asks_key(events: readonly BoardEvent[]): string {
  assert(events.every((event) => event.asked !== undefined), 'only what agents asked is keyed')
  const marks = events.map((event) => `${event.id} ${event.state} ${event.answered_at_ms ?? ''}`)
  assert(marks.every((mark) => !mark.includes('\n')), 'a mark is one line')
  return listening_key(marks)
}
