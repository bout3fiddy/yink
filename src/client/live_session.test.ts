import { expect, test } from 'bun:test'
import type { TLShapeId } from 'tldraw'
import { live_source_bytes_max } from './live_frame'
import { live_count_max, LiveSession, read_source, same_file, source_fits } from './live_session'

const starter = { name: 'One.tsx', source: '<b>One</b>' }
const id = (n: number) => ('shape:' + n) as TLShapeId

test('only bounded files and flat example data can be loaded', () => {
  expect(read_source(starter)).toEqual(starter)
  expect(source_fits('x'.repeat(live_source_bytes_max))).toBe(true)
  expect(source_fits('x'.repeat(live_source_bytes_max + 1))).toBe(false)
  expect(source_fits('🌱'.repeat(live_source_bytes_max / 4 + 1))).toBe(false)
  expect(source_fits('\t'.repeat(live_source_bytes_max))).toBe(false)
  for (const name of ['', 'file.exe', 'folder/file.tsx', '\u202efoo.tsx']) {
    expect(read_source({ ...starter, name })).toBe(null)
  }
  for (const data of [[2], null, { nested: {} }, { long: 'x'.repeat(8192) }]) {
    expect(read_source({ ...starter, data })).toBe(null)
  }
  const file = { ...starter, data: { name: 'Iris', count: 10, done: true } }
  expect(read_source(file)).toEqual(file)
  expect(same_file(file, structuredClone(file))).toBe(true)
  expect(same_file(file, { ...file, source: '<b/>' })).toBe(false)
  expect(same_file(file, { ...file, data: {} })).toBe(false)
})

test('views retain separate mounts and only the active view takes input', () => {
  const board = new LiveSession()
  for (let n = 0; n < live_count_max; n++) expect(board.play(id(n), starter)).toBe(true)
  expect(board.play(id(live_count_max), starter)).toBe(false)
  const first = board.state.get().runs.get(id(0))!
  board.focus({ id: id(0), mode: 'view' })
  expect(board.state.get().focus?.id).toBe(id(0))
  board.focus(null)
  expect(board.state.get().focus).toBeNull()
  expect(board.owns(id(0), first)).toBe(true)
  board.stop(id(0), first)
  board.focus({ id: id(0), mode: 'view' })
  expect(board.state.get().focus).toBeNull()
  expect(board.play(id(0), starter)).toBe(true)
  const replacement = board.state.get().runs.get(id(0))!
  board.stop(id(0), first)
  expect(board.owns(id(0), replacement)).toBe(true)
  expect(board.owns(id(0), first)).toBe(false)
  board.clear()
  expect(board.state.get().runs.size).toBe(0)
  expect(board.state.get().focus).toBeNull()
})

function live_dom_globals(win: import('happy-dom').Window) {
  const extra: Record<string, unknown> = {
    window: win,
    document: win.document,
    IS_REACT_ACT_ENVIRONMENT: true,
    navigator: win.navigator,
    location: win.location,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    SVGElement: win.SVGElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: win.matchMedia.bind(win),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    FontFace: class {
      status = 'loaded'
      load() { return Promise.resolve(this) }
    },
  }
  const saved = Object.entries(extra).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {},
    add() {},
    load: async () => [],
    check: () => true,
  } })
  return () => {
    for (const [key, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
}

async function live_board() {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Surface } = await import('./surface')
  const { createTLSchema, createTLStore, PageRecordType, toRichText } = await import('tldraw')
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/board' })
  const restore = live_dom_globals(win)
  const store = createTLStore({ schema: createTLSchema() })
  const page = PageRecordType.create({
    id: PageRecordType.createId('page'),
    name: 'Page 1',
    index: 'a1' as never,
  })
  store.put([page])
  let editor: import('tldraw').Editor | null = null
  const session = new LiveSession()
  let stop: (() => void) | null = null
  const root = createRoot(win.document.createElement('div') as unknown as Element)
  await act(async () => root.render(createElement(Surface, {
    store,
    visibility: () => 'inherit' as const,
    onMount: (ed: import('tldraw').Editor) => {
      editor = ed
      ed.setCurrentPage(page.id)
      stop = session.listen(ed)
    },
  })))
  await act(async () => {
    for (let n = 0; n < 20; n += 1) await Promise.resolve()
  })
  const place = async (id: TLShapeId) => {
    await act(async () => {
      editor!.createShape({
        id,
        type: 'geo',
        x: 20,
        y: 20,
        props: { w: 560, h: 420, richText: toRichText('One.tsx') },
        meta: { live: { name: 'One.tsx', source: 'export default () => <b>Hello</b>' } },
      })
    })
    return editor!.getShape(id)!.meta.live as { name: string; source: string }
  }
  const done = async () => {
    stop?.()
    await act(async () => root.unmount())
    restore()
  }
  return { act, editor: () => editor!, session, place, rich: toRichText, done }
}

test('grouping a running live preview keeps its view', async () => {
  const board = await live_board()
  try {
    const live = 'shape:live' as TLShapeId
    const other = 'shape:other' as TLShapeId
    const file = await board.place(live)
    await board.act(async () => {
      board.editor().createShape({
        id: other,
        type: 'geo',
        x: 650,
        y: 20,
        props: { w: 100, h: 100, richText: board.rich('Other') },
      })
    })
    expect(board.session.play(live, file)).toBe(true)
    const run = board.session.state.get().runs.get(live)!
    await board.act(async () => {
      board.editor().groupShapes([live, other])
    })
    expect(board.session.state.get().runs.get(live)).toBe(run)
    expect(board.session.state.get().focus).toEqual({ id: live, mode: 'view' })
  } finally {
    await board.done()
  }
})

type ShellEvent = new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => Event

type ShellAnimated = {
  cancelled: boolean
  effect: { getComputedTiming(): { endTime: number; progress: number } }
  finished: Promise<void>
  addEventListener(): void
  cancel(): void
}

function shell_motion(win: import('happy-dom').Window, running: Map<Element, ShellAnimated[]>) {
  const box = () => ({
    height: 40,
    width: 200,
    top: 0,
    left: 0,
    right: 200,
    bottom: 40,
    x: 0,
    y: 0,
    toJSON() {},
  })
  win.Element.prototype.getBoundingClientRect = box as never
  win.Element.prototype.animate = function (this: Element) {
    const motion: ShellAnimated = {
      cancelled: false,
      effect: { getComputedTiming: () => ({ endTime: 220, progress: 0 }) },
      finished: new Promise<void>(() => {}),
      addEventListener() {},
      cancel() { motion.cancelled = true },
    }
    running.set(this, [...(running.get(this) ?? []), motion])
    return motion
  } as never
  win.Element.prototype.getAnimations = function (this: Element) {
    return (running.get(this) ?? []).filter((motion) => !motion.cancelled)
  } as never
}

function create_shell_env(win: import('happy-dom').Window) {
  win.setTimeout = setTimeout as never
  win.clearTimeout = clearTimeout as never
  const doc = win.document
  const tokens: [string, string][] = [
    ['--standard', '220ms'], ['--quick', '160ms'], ['--open', '280ms'],
  ]
  for (const [token, value] of tokens) doc.documentElement.style.setProperty(token, value)
  shell_motion(win, new Map<Element, ShellAnimated[]>())
  const values: Record<string, unknown> = {
    window: win,
    document: doc,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    PointerEvent: win.PointerEvent,
    CustomEvent: win.CustomEvent,
    DOMRect: win.DOMRect,
    ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver,
    IntersectionObserver: win.IntersectionObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(values).map(([name, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    return [name, prior] as const
  })
  const posts: string[] = []
  const priorFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' && url === '/api/sessions') {
      posts.push(url)
      return Response.json({
        session: { id: 'abcdef0123456789', name: 'Retry', named_by: 'person', created_at_ms: 1 },
      })
    }
    if (url.startsWith('/api/features')) return Response.json({ features: {} })
    return Response.json({})
  }) as typeof fetch
  return {
    win,
    doc,
    posts,
    restore() {
      globalThis.fetch = priorFetch
      for (const [name, prior] of [...saved].reverse()) {
        if (prior) Object.defineProperty(globalThis, name, prior)
        else Reflect.deleteProperty(globalThis, name)
      }
      win.close()
    },
  }
}

test('a reopened empty board prompt still creates a board', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Window } = await import('happy-dom')
  const { SessionShell } = await import('./session_rail')
  const env = create_shell_env(new Window({ url: 'http://localhost/' }))
  const host = env.doc.createElement('div')
  env.doc.body.appendChild(host)
  const root = createRoot(host as never)
  const sessions = {
    list: [], answered: true, projects: [], arranged: [], news: {}, working: [],
    listening: [], presence: {}, named: {}, failed: false,
    merge() {}, remove() {}, file() {}, place() {},
  }
  const board_input = () =>
    env.doc.querySelector('input[aria-label="Board name"]') as unknown as HTMLInputElement
  const type_name = (input: HTMLInputElement, text: string) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      env.win.HTMLInputElement.prototype, 'value',
    )!
    const setter = descriptor.set!
    setter.call(input, text)
    const EventClass = env.win.Event as unknown as ShellEvent
    input.dispatchEvent(new EventClass('input', { bubbles: true }))
  }
  try {
    await act(async () => {
      root.render(createElement(SessionShell, {
        role: 'draw', sessions, active: null, title: null, project: null, stand: null,
        onStand() {}, onChoose() {}, screen: 'board', onScreen() {}, children: null,
      } as never))
    })
    const button = env.doc.querySelector('.rail__new') as unknown as HTMLButtonElement
    expect(button).not.toBeNull()
    await act(async () => button.click())
    const first = board_input()
    expect(first).not.toBeNull()
    await act(async () => first.blur())
    expect(board_input()).not.toBeNull()
    await act(async () => button.click())
    const again = board_input()
    expect(again).not.toBeNull()
    await act(async () => type_name(again, 'Retry'))
    await act(async () => {
      const EventClass = env.win.Event as unknown as ShellEvent
      again.closest('form')!.dispatchEvent(
        new EventClass('submit', { bubbles: true, cancelable: true }),
      )
    })
    expect(env.posts.length).toBe(1)
  } finally {
    await act(async () => root.unmount())
    env.restore()
  }
})
