import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import type { Phrase, TakeView } from '../shared/take'
import { TalkBoard } from './talk_board'
import { TalkSlip } from './talk_card'

const id = '0190f3a2-7c1e-7b0a-9d3e-000000000001'
const session = 'abcdabcdabcdabcd'
const phrase = (n: number, state: Phrase['state'], text?: string): Phrase => ({
  n, start_ms: (n - 1) * 1000, end_ms: n * 1000, ids: [], drawn_ms: [], state,
  ...(text !== undefined && { text }),
})
const view = (phrases: Phrase[], stopped: boolean, rev: number): TakeView => ({
  id, page: 'page:page', length_ms: phrases.length * 1000, stopped, hearing: false, rev, phrases,
})

function browser_install() {
  const win = new Window({ url: 'https://example/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (cancel: number) => clearTimeout(cancel),
    navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element,
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const was = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, was] as const
  })
  return {
    win,
    restore() {
      win.close()
      for (const [key, was] of [...saved].reverse()) {
        if (was) Object.defineProperty(globalThis, key, was)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}

test('a sent take is read until it has stopped and its phrases are settled', async () => {
  const env = browser_install()
  const before = globalThis.fetch
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    const body = asks === 1
      ? view([phrase(1, 'heard', 'first words')], false, 5)
      : asks === 2
        ? view([phrase(1, 'heard', 'first words'), phrase(2, 'closed')], true, 6)
        : view([phrase(1, 'heard', 'first words'), phrase(2, 'heard', 'last words')], true, 7)
    return Response.json(body)
  }) as unknown as typeof fetch
  const box = env.win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => {
      root.render(
        createElement(
          TalkBoard.Provider,
          { value: { session, editor: null, take: null, chat_open: true } },
          createElement(TalkSlip, { text: `Talked while sketching: take ${id}` }),
        ),
      )
    })
    for (let turn = 0; turn < 20 && !box.textContent?.includes('last words'); turn += 1) {
      await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
    }
    expect(box.textContent).toContain('last words')
    expect(asks).toBe(3)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})
