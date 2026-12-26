// What an agent is told of a page is of that page, whatever other pages are called.

import type { World } from '../world/world'
import { ledger_of, type PageNote } from './ledger'

type Placed = { id: string; typeName?: string; parentId?: string }
const depth_max = 64

// On which pages of a board the words stand that a note was written from.
function pages_of(world: World, records: readonly Placed[], { from }: PageNote): Set<string> {
  const by_id = new Map(records.map((record) => [record.id, record]))
  const pages = new Set<string>()
  for (const record of records) {
    if (!record.id.startsWith('shape:')) continue
    if (!world.marks.in(JSON.stringify(record)).some(({ word }) => from.includes(word))) continue
    let at: Placed | undefined = record
    for (let depth = 0; depth < depth_max && at?.id.startsWith('shape:'); depth += 1) {
      const parent: string = at.parentId ?? ''
      if (parent.startsWith('page:')) pages.add(parent)
      at = by_id.get(parent)
    }
  }
  return pages
}

export async function pages_told_check(world: World): Promise<void> {
  const { handed, requests, page_notes } = ledger_of(world)
  const drawings = new Map<string, readonly Placed[]>()
  for (const { id, text, program } of handed) {
    const request = requests.find((one) => one.id === id)
    if (request?.page === undefined || !world.boards.has(request.board)) continue
    for (const note of page_notes) {
      if (note.board !== request.board || note.board === null || !text.includes(note.word)) continue
      if (!drawings.has(note.board)) {
        const { json } = await world.stage.ask(`/api/drawing.json?session=${note.board}`)
        drawings.set(note.board, (json ?? []) as unknown as Placed[])
      }
      const pages = pages_of(world, drawings.get(note.board)!, note)
      if (pages.size === 0 || pages.has(request.page)) continue
      world.finding('what you approved is what runs', 'told of another page: its note',
        'An agent asked about one page was handed the note of another page.',
        `${id} on ${request.board}, asked on ${request.page}, to ${program.name}\nthe note ${
          note.word} was written from ${[...pages].join(', ')}\n${text.slice(0, 2000)}`)
    }
  }
}
