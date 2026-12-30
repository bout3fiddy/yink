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

test('an open card says a take is no longer kept once the board has let it go', async () => {
  const { BoardRegistry } = await import('../server/board_registry')
  const { take_page_route } = await import('../server/http_takes')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { takes_kept_max } = await import('../shared/take')
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const env = browser_install()
  const before = globalThis.fetch
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    expect(board.takes.hear_next()).toBeNull()
    const audio = Buffer.from([
      0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]).toString('base64')
    expect(board.takes.piece({
      take: id, page: 'page:page', phrase: 1, piece: 0, start_ms: 0, end_ms: 1000,
      ids: [], closed: true, audio,
    })).toBe('kept')
    expect(board.takes.stop(id, 1000)).toBe('kept')
    expect(board.takes.hear_next()?.whole).toBe(true)
    expect(board.takes.heard(id, 1, 1, 'the words said', true)).toBe('kept')
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://board.test')
      const action = url.pathname.slice('/api/whiteboard/'.length)
      const request = new Request(url, { method: 'GET', signal: init?.signal ?? undefined })
      return take_page_route(action, board, url, request)
    }) as unknown as typeof fetch
    const open = env.win.document.createElement('div')
    const root = createRoot(open as unknown as Element)
    try {
      await act(async () => {
        root.render(
          createElement(
            TalkBoard.Provider,
            { value: { session: 'default', editor: null, take: null, chat_open: true } },
            createElement(TalkSlip, { text: `Talked while sketching: take ${id}` }),
          ),
        )
      })
      for (let turn = 0; turn < 20 && !open.textContent?.includes('the words said'); turn += 1) {
        await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
      }
      expect(open.textContent).toContain('the words said')
      for (let n = 2; n <= takes_kept_max + 1; n += 1) {
        const next = `0190f3a2-7c1e-7b0a-9d3e-${String(n).padStart(12, '0')}`
        expect(board.takes.piece({
          take: next, page: 'page:page', phrase: 1, piece: 0, start_ms: 0, end_ms: 1000,
          ids: [], closed: true, audio: '',
        })).toBe('kept')
      }
      for (let turn = 0; turn < 20 && !open.textContent?.includes('No longer kept'); turn += 1) {
        await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
      }
      expect(open.textContent).toContain('No longer kept')
    } finally {
      await act(async () => root.unmount())
    }
  } finally {
    globalThis.fetch = before
    env.restore()
    registry.close()
  }
})

test('a take card keeps its words while the board cannot be reached', async () => {
  const env = browser_install()
  const before = globalThis.fetch
  const good = view([phrase(1, 'heard', 'first words')], true, 5)
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    return asks === 1
      ? Response.json(good)
      : new Response('Not now.', { status: 503, headers: { 'content-type': 'text/plain' } })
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
    for (let turn = 0; turn < 12; turn += 1) {
      await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
    }
    expect(box.textContent).toContain('first words')
    expect(box.textContent).not.toContain('No longer kept')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('a take card waits for a take the board has not kept yet', async () => {
  const env = browser_install()
  const before = globalThis.fetch
  const good = view([phrase(1, 'heard', 'first words')], true, 5)
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    return asks === 1
      ? Response.json(
        { code: 'take_gone', message: 'The board no longer keeps this take.' },
        { status: 404 },
      )
      : Response.json(good)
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
    for (let turn = 0; turn < 40 && !box.textContent?.includes('first words'); turn += 1) {
      await act(async () => new Promise<void>((done) => setTimeout(done, 50)))
    }
    expect(box.textContent).toContain('first words')
    expect(box.textContent).not.toContain('No longer kept')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('a take stopped in one chat is not sent from another chat', async () => {
  const { use_talk_draft } = await import('./talk_card')
  const { TalkTake } = await import('./talk_take')
  const held: import('./talk_take').TalkHeld = {
    id,
    length_ms: 1000,
    mode: 'sketch',
    board_ready: Promise.resolve(true),
    said: [{ n: 1, start_ms: 0, end_ms: 1000, ids: [], drawn_ms: [] }],
  }
  const moss = 'm-1fd877e005778aba-1'
  const env = browser_install()
  const before = globalThis.fetch
  globalThis.fetch = (async () =>
    Response.json(view([phrase(1, 'heard', 'for Moss')], true, 5))) as unknown as typeof fetch
  const take = new TalkTake(session)
  take.held.set([held])
  const sent: string[] = []
  let drafted: ReturnType<typeof use_talk_draft> | null = null
  function Field({ to }: { to?: string }) {
    drafted = use_talk_draft({
      composer: {
        at: to,
        text: '',
        pending: null,
        readable: true,
        busy: false,
        send_led: async (lead: string) => {
          sent.push(lead)
          return true
        },
      },
      composer_props: { session, linked: true, online: true },
      chat: { agents: ['Moss', 'Pip'], items: [], messages: [], crew: [], members: [] },
      lane: to === moss ? 'Moss' : 'Pip',
    } as never)
    return null
  }
  const root = createRoot(env.win.document.createElement('div') as unknown as Element)
  const show = (to?: string) =>
    act(async () => {
      root.render(
        createElement(
          TalkBoard.Provider,
          { value: { session, editor: null, take, chat_open: true } },
          createElement(Field, { to }),
        ),
      )
    })
  try {
    await show(moss)
    expect(drafted!.held).not.toBeNull()
    await show(undefined)
    await act(async () => {
      drafted!.send()
      await Bun.sleep(20)
    })
    expect(sent).toEqual([])
    expect(take.held.get()).toEqual([held])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('a take with an attached selection sent as the board splits follows it', async () => {
  const { use_talk_draft } = await import('./talk_card')
  const { TalkTake } = await import('./talk_take')
  const { board_draft_split, slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { draft_empty } = await import('./chat_delivery')
  const env = browser_install()
  const before = globalThis.fetch
  const gate = Promise.withResolvers<void>()
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/take/view')) await gate.promise
    return Response.json(view([phrase(1, 'heard', 'hi')], true, 2))
  }) as unknown as typeof fetch
  const moss = 'm-1fd877e005778aba-1'
  const pip = 'm-1fd877e005778aba-2'
  const selection = { session, ids: ['shape:left'], hash: 'a'.repeat(16) }
  const board = slot_get(session, undefined)
  slot_keep(board, { ...draft_empty, selection }, {}, false)
  slot_release(board)
  const take = new TalkTake(session)
  take.held.set([{
    id, length_ms: 1000, mode: 'sketch', board_ready: Promise.resolve(true),
    said: [{ n: 1, start_ms: 0, end_ms: 1000, ids: [], drawn_ms: [] }],
  }])
  const joined = [{ id: moss, label: 'Moss' }, { id: pip, label: 'Pip' }]
  const led: string[] = []
  let drafted: ReturnType<typeof use_talk_draft> | null = null
  function Field({ at }: { at: string | undefined }) {
    drafted = use_talk_draft({
      composer: {
        at, text: '', pending: null, readable: true, busy: false,
        send_led: async (lead: string | readonly string[], dest?: string | null) => {
          led.push(`${dest ?? 'board'}:${typeof lead === 'string' ? lead : lead.join(',')}`)
          return true
        },
      },
      composer_props: { session, linked: true, online: true },
      chat: { agents: ['Moss', 'Pip'], items: [], messages: [], crew: [], members: joined },
      lane: at === undefined ? null : at === moss ? 'Moss' : 'Pip',
    } as never)
    return null
  }
  const root = createRoot(env.win.document.createElement('div') as unknown as Element)
  const show = (at: string | undefined) =>
    act(async () => {
      root.render(createElement(TalkBoard.Provider,
        { value: { session, editor: null, take, chat_open: true } },
        createElement(Field, { at })))
      await Bun.sleep(0)
    })
  try {
    await show(undefined)
    await act(async () => { drafted!.send(); await Bun.sleep(0) })
    board_draft_split(session, joined, moss)
    await show(pip)
    await act(async () => { gate.resolve(); await Bun.sleep(20) })
    expect(led).toEqual([`${moss}:${id}`])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    for (const chat of [undefined, moss, pip]) slot_release(slot_get(session, chat))
    env.restore()
  }
})
