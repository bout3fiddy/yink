import { describe, expect, test } from 'bun:test'
import { agent_place_keep, chat_view_key, lane_key, on_lane_ask, lane_ask } from './agent_open'
import { kept_page, page_key, page_opening, pages_listed } from './board_pages'

const memory = () => {
  const kept = new Map<string, string>()
  return {
    kept,
    store: {
      setItem: (key: string, value: string) => void kept.set(key, value),
      getItem: (key: string) => kept.get(key) ?? null,
    },
  }
}

describe('an agent pressed opens its board on its page', () => {
  // Regression, 2026-12-18: an agent pressed on Home opened its board on the page this device
  // was last on, with the chat it last had, so its chat and the page shown disagreed. The
  // boundary is what Home leaves for the board it opens: the board opens on what is kept.
  test('the board opens on the agent’s page, its chat chosen and open', () => {
    const { kept, store } = memory()
    kept.set(page_key('0123456789abcdef'), 'page:elsewhere')
    agent_place_keep('draw', '0123456789abcdef', 'page:agent', 'Lark', () => store)
    const pages = pages_listed([
      { id: 'page:elsewhere', index: 'a1' },
      { id: 'page:agent', index: 'a2' },
      { id: 'page:newest', index: 'a3' },
    ], null)
    const front = kept_page(() => store, '0123456789abcdef')
    expect(page_opening(pages, front)).toBe('page:agent')
    expect(kept.get(lane_key('0123456789abcdef'))).toBe('Lark')
    expect(kept.get(chat_view_key('draw'))).toBe('chat')
  })

  test('an agent that worked on no page leaves the page as it was', () => {
    const { kept, store } = memory()
    kept.set(page_key('0123456789abcdef'), 'page:elsewhere')
    agent_place_keep('draw', '0123456789abcdef', null, 'Lark', () => store)
    expect(kept.get(page_key('0123456789abcdef'))).toBe('page:elsewhere')
    expect(kept.get(lane_key('0123456789abcdef'))).toBe('Lark')
  })

  test('on the board, an agent pressed is asked of the chat of that board only', () => {
    const heard: string[] = []
    const stop = on_lane_ask((session, lane) => heard.push(`${session} ${lane}`))
    lane_ask('0123456789abcdef', 'Lark')
    stop()
    lane_ask('0123456789abcdef', 'Plover')
    expect(heard).toEqual(['0123456789abcdef Lark'])
  })
})
