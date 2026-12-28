import { expect, test } from 'bun:test'
import { invite_ttl_ms } from '../shared/multiplayer'
import { VirtualTime } from '../simulation/virtual_time'
import { Guests } from '../server/guests'
test('a retrying knock poll returns one admission until the knock expires', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  const board = '0123456789abcdef'
  const invite = guests.invite_create(board)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock !== 'object') throw new Error('expected knock')
  const admitted = guests.admit(board, kick_id(knock))
  if (typeof admitted !== 'object') throw new Error('expected admission')
  const first = guests.knock_poll(knock.id, knock.secret, 'retry')
  if (first?.state !== 'admitted') throw new Error('expected token')
  const second = guests.knock_poll(knock.id, knock.secret, 'retry')
  expect(second).toEqual(first)
  expect(guests.list(board).map((guest) => guest.id)).toEqual([admitted.id])
  expect(guests.knock_poll(knock.id, '00'.repeat(32), 'retry')).toBeNull()
  time.advance(invite_ttl_ms)
  expect(guests.knock_poll(knock.id, knock.secret, 'retry')).toBeNull()
})

function kick_id(knock: { id: string }): string {
  return knock.id
}

test('a guest can still ask to join when the browser refuses storage', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { GuestKnockPage } = await import('./guest_page')
  const code = '0123456789abcdef0123456789abcdef'
  const page = await refused_page(code)
  const knocked: string[] = []
  const before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/invite-info')) {
      return Response.json({ board: code, board_name: 'Plans', owner_name: 'Ada' })
    }
    if (url.endsWith('/knock')) {
      const asked = JSON.parse(String(init?.body)) as { name: string }
      knocked.push(asked.name)
      return Response.json({ id: '0123456789abcdef', secret: 'a'.repeat(64) })
    }
    return Response.json({ state: 'waiting' })
  }) as typeof fetch
  const container = page.win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  let render_error: unknown = null
  try {
    try {
      await act(async () => root.render(createElement(GuestKnockPage, { code })))
      await act(async () => { for (let n = 0; n < 16; n += 1) await Promise.resolve() })
    } catch (error) {
      render_error = error
    }
    expect(render_error).toBeNull()
    const input = container.querySelector('#mp-door-name')!
    const form = container.querySelector('form')!
    expect([input, form]).not.toContain(null)
    await act(async () => react_props(input).onChange!({ target: { value: 'Sam' } } as never))
    await act(async () => {
      form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    })
    await act(async () => { for (let n = 0; n < 16; n += 1) await Promise.resolve() })
    expect(knocked).toEqual(['Sam'])
    expect(container.textContent).toContain('Knocking')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    page.restore()
  }
})
async function refused_page(code: string) {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: `http://localhost/?guest=${code}` })
  const refuse = (): never => { throw new DOMException('Storage is refused', 'SecurityError') }
  const storage = { getItem: refuse, setItem: refuse, removeItem: refuse }
  Object.defineProperty(win, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(win, 'sessionStorage', { configurable: true, value: storage })
  const entries: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(entries).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  return {
    win,
    restore() {
      for (const [key, prior] of saved) prior
        ? Object.defineProperty(globalThis, key, prior)
        : Reflect.deleteProperty(globalThis, key)
      win.close()
    },
  }
}
function react_props(node: object): Record<string, (...args: never[]) => unknown> {
  const key = Object.getOwnPropertyNames(node).find((name) => name.startsWith('__reactProps$'))
  if (key === undefined) throw new Error('React props not found')
  return (node as unknown as Record<string, Record<string, (...args: never[]) => unknown>>)[key]!
}

test('the door retries an invite lookup that failed before showing the board', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { GuestKnockPage } = await import('./guest_page')
  const { Window } = await import('happy-dom')
  const code = '0123456789abcdef0123456789abcdef'
  const win = new Window({ url: `http://localhost/?guest=${code}` })
  const real_set_timeout = globalThis.setTimeout
  Object.defineProperty(win, 'setTimeout', {
    configurable: true,
    value: (run: () => void) => real_set_timeout(run, 0),
  })
  const entries: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => real_set_timeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(entries).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  let calls = 0
  const before = globalThis.fetch
  globalThis.fetch = (async () => {
    calls += 1
    if (calls === 1) return new Response('busy', { status: 503 })
    if (calls === 2) throw new TypeError('Failed to fetch')
    return Response.json({ board: code, board_name: 'Plans', owner_name: 'Ada' })
  }) as unknown as typeof fetch
  const container = win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  try {
    await act(async () => root.render(createElement(GuestKnockPage, { code })))
    await act(async () => new Promise((done) => real_set_timeout(done, 40)))
    expect(calls).toBeGreaterThan(1)
    expect(container.textContent).not.toContain('Finding the board')
    expect(container.textContent).toContain('Plans')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior)
      : Reflect.deleteProperty(globalThis, key)
    win.close()
  }
})


test('the door follows a board rename while the guest waits to be let in', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { GuestKnockPage } = await import('./guest_page')
  const { BoardRegistry } = await import('../server/board_registry')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { guests_reset } = await import('../server/http_guest_gate')
  const { multiplayer_route } = await import('../server/http_multiplayer')
  const { pairing_create } = await import('../server/pairing')
  const time = new VirtualTime()
  const guests = guests_reset(new Guests(time))
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Plans')
  if (created.kind !== 'created') throw new Error('expected board')
  const board = created.session.id
  const { code } = guests.invite_create(board)
  const page = await refused_page(code)
  const real_set_interval = globalThis.setInterval
  Object.defineProperty(page.win, 'setInterval', {
    configurable: true,
    value: (run: () => void) => real_set_interval(run, 5),
  })
  Object.defineProperty(page.win, 'clearInterval', {
    configurable: true,
    value: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  })
  const before = globalThis.fetch
  const ctx = {
    registry, home: null, owner: false, guest: null, secure: false,
    pairing: pairing_create('127.0.0.1', 5173),
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const headers = new Headers(init?.headers)
    if (typeof init?.body === 'string') headers.set('content-length', String(init.body.length))
    return multiplayer_route(new Request(url, { ...init, headers }), url, ctx)
  }) as typeof fetch
  const container = page.win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  const settles = async (text: string) => {
    for (let n = 0; n < 300 && !container.textContent?.includes(text); n += 1) {
      await act(async () => new Promise<void>((done) => setTimeout(done, 10)))
    }
    expect(container.textContent).toContain(text)
  }
  try {
    await act(async () => root.render(createElement(GuestKnockPage, { code })))
    await settles('Plans')
    const input = container.querySelector('#mp-door-name')!
    const form = container.querySelector('form')!
    await act(async () => react_props(input).onChange!({ target: { value: 'Sam' } } as never))
    await act(async () => {
      form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    })
    await settles('Knocking')
    expect(registry.rename(board, 'Renamed', 'person').kind).toBe('renamed')
    await settles('Renamed')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    page.restore()
    registry.destroy()
    guests_reset()
  }
})

test('a knock ends on the server’s word and never on a wall clock step', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { GuestKnockPage } = await import('./guest_page')
  const code = '0123456789abcdef0123456789abcdef'
  const page = await refused_page(code)
  const ticks: (() => void)[] = []
  page.win.setInterval = ((run: () => void) => {
    ticks.push(run)
    return ticks.length
  }) as unknown as typeof page.win.setInterval
  const real_now = Date.now
  let now = 1_700_000_000_000
  Date.now = () => now
  const before = globalThis.fetch
  let polls = 0
  let ended = false
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/invite-info')) {
      return Response.json({ board: code, board_name: 'Plans', owner_name: 'Ada' })
    }
    if (url.endsWith('/knock')) {
      return Response.json({ id: '0123456789abcdef', secret: 'a'.repeat(64) })
    }
    if (url.includes('/knock/poll')) {
      polls += 1
      if (ended) return new Response('gone', { status: 404 })
    }
    return Response.json({ state: 'waiting' })
  }) as typeof fetch
  const container = page.win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  const tick = async () => {
    const armed = ticks.at(-1)
    if (armed === undefined) throw new Error('knock polling was not armed')
    await act(async () => {
      armed()
      for (let n = 0; n < 16; n += 1) await Promise.resolve()
    })
  }
  try {
    await act(async () => root.render(createElement(GuestKnockPage, { code })))
    await act(async () => { for (let n = 0; n < 16; n += 1) await Promise.resolve() })
    const input = container.querySelector('#mp-door-name')!
    const form = container.querySelector('form')!
    await act(async () => react_props(input).onChange!({ target: { value: 'Sam' } } as never))
    await act(async () => {
      form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    })
    await act(async () => { for (let n = 0; n < 16; n += 1) await Promise.resolve() })
    expect(container.textContent).toContain('Knocking')
    now += invite_ttl_ms + 1
    await tick()
    expect(polls).toBe(1)
    expect(container.textContent).toContain('Knocking')
    ended = true
    await tick()
    expect(container.textContent).toContain('This invite has run out')
  } finally {
    await act(async () => root.unmount())
    Date.now = real_now
    globalThis.fetch = before
    page.restore()
  }
})

test('a guest sees a live component’s shared source without running it', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Surface } = await import('./surface')
  const { createTLSchema, createTLStore, PageRecordType, toRichText } = await import('tldraw')
  const page = await refused_page('0123456789abcdef0123456789abcdef')
  const win = page.win
  const extra: Record<string, unknown> = {
    navigator: win.navigator, location: win.location, HTMLElement: win.HTMLElement,
    Element: win.Element, Node: win.Node, SVGElement: win.SVGElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: win.matchMedia.bind(win),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  }
  const saved = Object.entries(extra).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true,
  } })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768,
      width: 1024, height: 768, toJSON: () => ({}),
    }),
  })
  const store = createTLStore({ schema: createTLSchema() })
  const board_page = PageRecordType.create({
    id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as never,
  })
  store.put([board_page])
  const container = win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  const source = 'const shared_secret = 7734'
  try {
    await act(async () => root.render(createElement(Surface, {
      store,
      visibility: () => 'inherit' as const,
      onMount: (editor: import('tldraw').Editor) => {
        editor.setCurrentPage(board_page.id)
        editor.createShape({
          type: 'geo', x: 20, y: 20,
          props: { w: 560, h: 420, richText: toRichText('Greenhouse.tsx') },
          meta: { live: { name: 'Greenhouse.tsx', source } },
        })
      },
    })))
    await act(async () => {
      for (let n = 0; n < 30; n += 1) await Promise.resolve()
      for (let n = 0; n < 8; n += 1) await new Promise((done) => setTimeout(done, 5))
    })
    expect(container.textContent).toContain(source)
    expect(container.querySelectorAll('iframe').length).toBe(0)
  } finally {
    await act(async () => root.unmount())
    for (const [key, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    page.restore()
  }
})
test('a guest board restores the Pencil the device has met', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { GuestBoardPage } = await import('./guest_page')
  const { finger_holds_tool } = await import('./finger')
  const { tleditors } = await import('tldraw')
  const page = await guest_board_page()
  page.win.localStorage.setItem('tldraw-sync.pencil', 'yes')
  const root = createRoot(page.win.document.createElement('div') as unknown as Element)
  try {
    await act(async () => root.render(createElement(GuestBoardPage, {
      guest: { id: '0123456789abcdef', board: 'abcdef0123456789', name: 'Sam' },
      board_name: 'Plans', owner_name: 'Ada',
    })))
    for (let n = 0; n < 80 && !tleditors.getMounted()[0]; n += 1)
      await act(async () => new Promise<void>((done) => setTimeout(done, 5)))
    const editor = tleditors.getMounted()[0]
    expect(editor).toBeDefined()
    expect(editor!.getInstanceState().isPenMode && !finger_holds_tool(editor!)).toBe(true)
    page.win.localStorage.removeItem('tldraw-sync.pencil')
    const pen = new page.win.PointerEvent('pointerdown', { bubbles: true, pointerType: 'pen' })
    await act(async () => { page.win.dispatchEvent(pen) })
    expect(page.win.localStorage.getItem('tldraw-sync.pencil')).toBe('yes')
  } finally {
    await act(async () => root.unmount())
    page.restore()
  }
})
async function guest_board_page() {
  const t = await import('tldraw'), { TLSocketRoom } = await import('@tldraw/sync-core')
  const page = await refused_page('0123456789abcdef0123456789abcdef'), win = page.win
  const values = new Map<string, string>()
  Object.assign(win.localStorage, {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => void values.set(k, v),
    removeItem: (k: string) => void values.delete(k),
  })
  Object.defineProperty(win.navigator, 'maxTouchPoints', { configurable: true, value: 1 })
  const room = new TLSocketRoom({ schema: t.createTLSchema() })
  class Socket extends EventTarget {
    readyState = 0
    onopen?: (event: Event) => void; onmessage?: (event: MessageEvent) => void
    constructor(readonly url: string) {
      super()
      setTimeout(() => {
        this.readyState = 1
        room.handleSocketConnect({ sessionId: 'test', socket: { readyState: 1, close() {},
          send: (data: string) => setTimeout(() => this.onmessage?.({ data } as MessageEvent), 0),
        } as never })
        this.onopen?.({} as Event)
      }, 0)
    }
    send(data: string) { room.handleSocketMessage('test', data) } close() {}
  }
  const extra = {
    navigator: win.navigator, location: win.location, localStorage: win.localStorage,
    sessionStorage: win.sessionStorage, WebSocket: Socket,
    getComputedStyle: (el: never) => new Proxy(win.getComputedStyle.call(win, el), {
      get: (target, prop: string) => prop.startsWith('padding') ? '0px' :
        typeof Reflect.get(target, prop) === 'function' ? Reflect.get(target, prop).bind(target) :
        Reflect.get(target, prop),
    }),
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, SVGElement: win.SVGElement,
    HTMLIFrameElement: win.HTMLIFrameElement, matchMedia: win.matchMedia.bind(win),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: win.MutationObserver,
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  }
  const prior = { navigator: globalThis.navigator, WebSocket: globalThis.WebSocket }
  Object.assign(globalThis, extra)
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true } })
  const restore = () => {
    for (const key of Object.keys(extra)) Reflect.deleteProperty(globalThis, key)
    Object.assign(globalThis, prior)
    page.restore()
    room.close()
  }
  return { win, restore }
}

test('a new Pencil tip after a lost lift starts its own stroke on a guest board', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { GuestBoardPage } = await import('./guest_page')
  const { tleditors } = await import('tldraw')
  const page = await guest_board_page()
  const own = {
    PointerEvent: page.win.PointerEvent, Event: page.win.Event,
    HTMLVideoElement: page.win.HTMLVideoElement,
  }
  const prior: Record<string, PropertyDescriptor | undefined> = {}
  for (const key of Object.keys(own)) prior[key] = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.assign(globalThis, own)
  const container = page.win.document.createElement('div')
  page.win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  try {
    await act(async () => root.render(createElement(GuestBoardPage, {
      guest: { id: '0123456789abcdef', board: 'abcdef0123456789', name: 'Sam' },
      board_name: 'Plans', owner_name: 'Ada',
    })))
    for (let n = 0; n < 120 && !tleditors.getMounted()[0]; n += 1)
      await act(async () => new Promise<void>((done) => setTimeout(done, 5)))
    const editor = tleditors.getMounted()[0]
    expect(editor).toBeDefined()
    const canvas = container.querySelector('.tl-canvas')
    expect(canvas).not.toBeNull()
    const pen = (id: number, type: string, x: number, y: number, buttons: number) =>
      canvas!.dispatchEvent(new page.win.PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: id, pointerType: 'pen',
        isPrimary: true, button: type === 'pointerup' ? -1 : 0, buttons, clientX: x, clientY: y,
      }))
    await act(async () => {
      pen(7, 'pointerdown', 220, 240, 1)
      await new Promise<void>((done) => setTimeout(done, 20))
    })
    expect(editor!.isIn('draw.drawing')).toBe(true)
    const body = page.win.document.body
    await act(async () => {
      body.dispatchEvent(new page.win.PointerEvent('pointermove', {
        bubbles: true, pointerId: 7, pointerType: 'pen', isPrimary: true,
        button: 0, buttons: 1, clientX: 250, clientY: 260,
      }))
      await new Promise<void>((done) => setTimeout(done, 40))
    })
    expect(editor!.getCurrentPageShapes().filter((s) => s.type === 'draw').length).toBe(1)
    await act(async () => {
      pen(8, 'pointerdown', 520, 560, 1)
      await new Promise<void>((done) => setTimeout(done, 20))
      body.dispatchEvent(new page.win.PointerEvent('pointermove', {
        bubbles: true, pointerId: 8, pointerType: 'pen', isPrimary: true,
        button: 0, buttons: 1, clientX: 540, clientY: 580,
      }))
      await new Promise<void>((done) => setTimeout(done, 40))
    })
    const strokes = editor!.getCurrentPageShapes().filter((s) => s.type === 'draw')
    expect(strokes.length).toBe(2)
    expect((strokes[0]!.props as { isComplete: boolean }).isComplete).toBe(true)
  } finally {
    await act(async () => root.unmount())
    for (const [key, desc] of Object.entries(prior)) desc
      ? Object.defineProperty(globalThis, key, desc)
      : Reflect.deleteProperty(globalThis, key)
    page.restore()
  }
})
