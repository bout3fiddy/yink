import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Box, type Editor, type TLPageId, type TLShape } from 'tldraw'
import { board_home_close, board_home_open_on, board_home_set } from './board_home_open'
import { follow_hub } from './follow_client'
import { shapes_page } from './page_in_front'
import { place_go, place_reachable, use_place_go } from './place_go'

type StubShape = { readonly id: string; readonly page: TLPageId; readonly hidden?: boolean }

function editor_stub(initial: TLPageId, shapes: readonly StubShape[]) {
  let current = initial
  const by_id = new Map(shapes.map((shape) => [shape.id, shape]))
  const surface = {
    closest: (selector: string) => (selector === '.board' ? { dataset: {} } : null),
  }
  const container = {
    closest: (selector: string) => (selector === '.surface' ? surface : null),
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
  }
  const editor = {
    store: {},
    getContainer: () => container,
    getShape: (id: string) => by_id.get(id) as unknown as TLShape | undefined,
    getAncestorPageId: (shape: StubShape) => shape.page,
    getCurrentPageId: () => current,
    setCurrentPage: (page: TLPageId) => {
      current = page
    },
    isShapeHidden: (shape: StubShape) => shape.hidden === true,
    isShapeOfType: () => false,
    getShapePageBounds: () => new Box(0, 0, 40, 20),
    updateViewportScreenBounds() {},
    getViewportScreenBounds: () => ({ w: 800, h: 600 }),
    getCameraOptions: () => ({ zoomSteps: [0.05, 1] }),
    getBaseZoom: () => 1,
    setCameraOptions() {},
    setCamera() {},
    on() {},
    off() {},
    getCamera: () => ({ x: 0, y: 0, z: 1 }),
  } as unknown as Editor
  return { editor, current: () => current }
}

test('a hidden shape on another page is unreachable and leaves the current page alone', () => {
  const { editor, current } = editor_stub('page:notes' as TLPageId, [
    { id: 'shape:old', page: 'page:archive' as TLPageId, hidden: true },
  ])
  const place = { ids: ['shape:old'] }

  expect(shapes_page(editor, place.ids)).toBeNull()
  expect(place_reachable(editor, place)).toBe(false)
  expect(place_go(editor, place)).toBe(false)
  expect(current()).toBe('page:notes' as TLPageId)
})

test('a place with both hidden and shown shapes on another page still resolves that page', () => {
  const other = 'page:archive' as TLPageId
  const { editor, current } = editor_stub('page:notes' as TLPageId, [
    { id: 'shape:old', page: other, hidden: true },
    { id: 'shape:live', page: other, hidden: false },
    { id: 'shape:elsewhere', page: 'page:notes' as TLPageId, hidden: false },
  ])

  expect(shapes_page(editor, ['shape:old', 'shape:live'])).toBe(other)
  expect(place_reachable(editor, { ids: ['shape:old', 'shape:live'] })).toBe(true)
  expect(shapes_page(editor, ['shape:live', 'shape:elsewhere'])).toBeNull()
  expect(shapes_page(editor, ['shape:missing', 'shape:live'])).toBeNull()
  expect(current()).toBe('page:notes' as TLPageId)
})

function follow_dom_setup() {
  const before = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    getComputedStyle: globalThis.getComputedStyle,
    KeyframeEffect: globalThis.KeyframeEffect,
    Animation: globalThis.Animation,
  }
  const posted: Array<Record<string, unknown>> = []
  const fetch = Object.assign(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('closed')), {
            once: true,
          }),
        )
      }
      posted.push(JSON.parse(String(init.body)))
      return Response.json({})
    },
    { preconnect: before.fetch?.preconnect },
  )
  const document = Object.assign(new EventTarget(), { hidden: false, documentElement: {} })
  Object.assign(globalThis, {
    document,
    window: Object.assign(new EventTarget(), {
      document,
      location: { protocol: 'https:', host: 'board.example' },
      setTimeout,
      clearTimeout,
    }),
    fetch,
    getComputedStyle: () => ({ visibility: 'visible', getPropertyValue: () => '0ms' }),
    KeyframeEffect: class {
      getComputedTiming() {
        return { progress: 1 }
      }
    },
    Animation: class {
      currentTime = 0
    },
  })
  return {
    posted,
    restore() {
      const globals = globalThis as Record<string, unknown>
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete globals[key]
        else globals[key] = value
      }
    },
  }
}

test('a chat place on another page publishes follow_page_turned', async () => {
  const dom = follow_dom_setup()
  const session = '0123456789abcdef'
  const { editor, current } = editor_stub('page:one' as TLPageId, [
    { id: 'shape:same', page: 'page:one' as TLPageId },
    { id: 'shape:other', page: 'page:two' as TLPageId },
    { id: 'shape:hidden', page: 'page:two' as TLPageId, hidden: true },
  ])
  let go!: ReturnType<typeof use_place_go>
  function Harness() {
    go = use_place_go(session, editor, true, () => {}, () => board_home_close(session))
    return null
  }
  board_home_set(session)
  follow_hub.enable(true)
  try {
    renderToStaticMarkup(createElement(Harness))
    // Same-page and hidden off-page links do not publish a page turn.
    expect(go({ ids: ['shape:hidden'] })).toBe('no_shape')
    expect(go({ ids: ['shape:same'] })).toBe('went')
    await Promise.resolve()
    await Promise.resolve()
    expect(dom.posted).toEqual([])

    expect(go({ ids: ['shape:other'] })).toBe('went')
    expect(current()).toBe('page:two' as TLPageId)
    expect(board_home_open_on()).toBeNull()
    await Promise.resolve()
    await Promise.resolve()
    expect(
      dom.posted.some(
        (patch) =>
          patch.kind === 'place' && patch.board === session && patch.page === 'page:two',
      ),
    ).toBe(true)
  } finally {
    follow_hub.enable(false)
    board_home_close(session)
    board_home_set(null)
    dom.restore()
  }
})
