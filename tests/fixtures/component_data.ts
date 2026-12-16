import type { Ask } from '../../src/shared/board_asks'
import type { ChatResponse } from '../../src/shared/board_chat'
import { event_kinds, whiteboard_protocol } from '../../src/shared/whiteboard'

const pip = { id: 'initial', label: 'Pip' }
const names = ['Alder', pip.label, 'Moss'] as const
export const session = 'default'
export const titles = ['Count the boats', 'Mark the pier', 'Measure the tide'] as const
export const asks: Ask[] = titles.map((title, index) => ({
  board: session,
  id: '018f1f2e-7b3c-7a11-8a22-0123456789a' + index,
  title,
  state: 'check',
  who: names[index]!,
  page: null,
  page_name: null,
  at_ms: 3000 - index,
  ended_ms: 4000 - index,
  seq: 3 - index,
  chat: pip.id,
}))

// Keep the answer in its original chat when the agent leaves.
export function conversation(ended: boolean, single: boolean): ChatResponse & { protocol: number } {
  const crew = ended ? [] : [pip.label]
  const cards = single ? asks.slice(-1) : [...asks].reverse()
  return {
    protocol: whiteboard_protocol, session, crew, listening: crew, members: ended ? [] : [pip],
    startable: ['Claude', 'Codex'], answers_count: cards.length, changes_count: ended ? 4 : 3,
    items: cards.map((ask) => ({
      id: ask.id, kind: event_kinds[0], request_id: null, claim: pip,
      state: 'updated', text: ask.title, reply: ask.title + ' is done.', status: null,
      created_at_ms: ask.at_ms, answered_at_ms: ask.ended_ms, answer_seq: ask.seq,
      include_sketch: false, shapes_count: null, sketch_hash: null, canvas_revision: null,
    })),
  }
}
