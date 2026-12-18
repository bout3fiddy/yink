import { describe, expect, test } from 'bun:test'
import { chat_page, page_chat, work_places, type WorkedItem } from './agent_pages'
import { board_agents_now } from './board_agents_now'

const lark = { id: 'm-0000000000000001-1', label: 'Lark' }
const plover = { id: 'm-0000000000000002-2', label: 'Plover' }
const joined = [lark, plover]
const item = (claim: typeof lark, at: number, page?: string, drew?: string): WorkedItem => ({
  claim,
  text: 'Draw it',
  created_at_ms: at,
  ...(page !== undefined && { page }),
  ...(drew !== undefined && { canvas_page: drew }),
})

describe('an agent’s page', () => {
  test('a chat turns to the page its agent last worked on, where its answer drew', () => {
    const places = work_places([item(lark, 1, 'page:a'), item(lark, 2, 'page:a', 'page:b')], joined)
    expect(chat_page(places, lark.id, new Set(['page:a', 'page:b']))).toBe('page:b')
    expect(places.first.get(lark.id)).toBe('page:a')
    expect(chat_page(places, lark.id, new Set(['page:a']))).toBeNull()
  })

  test('a page turned by hand switches to the agent that worked there last', () => {
    const places = work_places([item(lark, 1, 'page:a'), item(plover, 2, 'page:a')], joined)
    expect(page_chat(places, 'page:a')).toBe(plover.id)
    expect(page_chat(places, 'page:untouched')).toBeNull()
  })

  test('requests are read in the order they were sent', () => {
    const places = work_places([item(plover, 9, 'page:a'), item(lark, 3, 'page:a')], joined)
    expect(page_chat(places, 'page:a')).toBe(plover.id)
  })

  // Regression, 2026-12-18: an agent pressed on Home opened its board on whatever page the
  // device was last on, because what Home was told of an idle agent named no page.
  test('Home is told the page an idle agent last worked on', () => {
    const events = [
      { state: 'done', created_at_ms: 1, claim: { id: lark.id }, page: 'page:a' },
      {
        state: 'done',
        created_at_ms: 2,
        claim: { id: lark.id },
        page: 'page:a',
        canvas_page: 'page:b',
      },
      { state: 'done', created_at_ms: 3, claim: { id: plover.id }, page: 'page:c' },
    ]
    const agents = board_agents_now('0123456789abcdef', joined, () => true, events)
    expect(agents.map((one) => [one.name, one.state, one.page])).toEqual([
      ['Lark', 'idle', 'page:b'],
      ['Plover', 'idle', 'page:c'],
    ])
  })
})
