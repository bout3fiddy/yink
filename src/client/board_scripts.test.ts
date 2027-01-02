import { expect, test } from 'bun:test'
import { revision_change } from './sketch_run'
import {
  activation,
  edit_apply,
  hides_take,
  labels_take,
  standing_next,
  type Standing,
} from './board_scripts'
import { script_edit_refused } from '../shared/board_script'

const stand = (said: string, phase: Standing['phase']) => new Map([['a', { said, phase }]])
const none = new Map<string, Standing>()

test('a standing stop comes, keeps its words as it goes, and can come again', () => {
  const coming = standing_next(none, new Map([['a', 'Stop']]))
  expect(coming).toEqual(stand('Stop', 'coming'))

  expect(standing_next(coming, new Map([['a', 'Bar 2']]))).toEqual(stand('Bar 2', 'coming'))
  const there = stand('Bar 2', 'there')
  expect(standing_next(there, new Map([['a', 'Bar 3']]))).toEqual(stand('Bar 3', 'there'))
  expect(standing_next(there, new Map([['a', 'Bar 2']])).get('a')).toBe(there.get('a'))

  const going = standing_next(there, new Map())
  expect(going).toEqual(stand('Bar 2', 'going'))
  expect(standing_next(going, new Map()).get('a')).toBe(going.get('a'))
  expect(standing_next(going, new Map([['a', 'Stop']]))).toEqual(stand('Stop', 'coming'))
  expect(standing_next(none, new Map())).toEqual(none)
})

test('a failed source awaits an explicit retry and permission follows its hash', () => {
  const prior = { failed: 'broken', hash: 'first' }
  expect(activation(prior, 'first', ['first'])).toBe(prior)
  expect(activation(undefined, 'first', ['first'])).toBe('start')
  expect(activation(prior, 'other', ['first'])).toBe('idle')
  expect(activation(prior, 'other', ['other'])).toBe('start')
})

test('only a read-only sketch can adopt changed inputs mid-run', () => {
  expect(revision_change('one', 'one', 0)).toBe('same')
  expect(revision_change('one', 'one', 2)).toBe('same')
  expect(revision_change('one', 'two', 0)).toBe('refresh')
  expect(revision_change('one', 'two', 1)).toBe('stale')
})

test('a script hides only shapes on the board, however many it names', () => {
  const editor = { getShape: (id: string) => (id.startsWith('shape:here') ? { id } : undefined) }
  const hidden = new Set<string>()
  for (let call = 0; call < 4; call += 1) {
    const ids = Array.from({ length: 256 }, (_, n) => `shape:gone-${call}-${n}`)
    hides_take(editor as never, hidden, [...ids.slice(1), `shape:here-${call % 2}`])
  }
  expect([...hidden].sort()).toEqual(['shape:here-0', 'shape:here-1'])
})

test('a script edit that reaches into a locked group changes nothing at all', () => {
  const shape = (id: string, parentId: string, isLocked: boolean) => {
    return { id, type: 'geo', parentId, isLocked, x: 0, props: {}, meta: {} }
  }
  const shapes = new Map([
    ['shape:group', shape('shape:group', 'page:p', true)],
    ['shape:held', shape('shape:held', 'shape:group', false)],
    ['shape:free', shape('shape:free', 'page:p', false)],
  ])
  const locked = (s: { parentId: string; isLocked: boolean }): boolean => {
    const parent = shapes.get(s.parentId)
    return s.isLocked || (parent !== undefined && locked(parent))
  }
  const editor = {
    getAncestorPageId: () => 'page:p',
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) =>
      new Set(
        ids.flatMap((id) => [
          id,
          ...[...shapes.values()].filter((s) => s.parentId === id).map((s) => s.id),
        ]),
      ),
    isShapeOrAncestorLocked: locked,
    run: () => {
      throw new Error('nothing is made')
    },
  }

  const edit = { update: [{ id: 'shape:free', x: 99 }], remove: ['shape:held'], add: [] }
  const refused = { ok: false, reason: script_edit_refused.shapes }
  expect(edit_apply(editor as never, edit)).toEqual(refused)
})

test('a script edit that removes a group holding a locked shape changes nothing at all', () => {
  const shape = (id: string, parentId: string, isLocked: boolean) => {
    return { id, type: 'geo', parentId, isLocked, x: 0, props: {}, meta: {} }
  }
  const shapes = new Map([
    ['shape:group', shape('shape:group', 'page:p', false)],
    ['shape:held', shape('shape:held', 'shape:group', true)],
  ])
  const editor = {
    getAncestorPageId: () => 'page:p',
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) =>
      new Set([...ids, ...[...shapes.values()].filter((s) => ids.includes(s.parentId))
        .map((s) => s.id)]),
    isShapeOrAncestorLocked: (s: { isLocked: boolean }) => s.isLocked,
    run: () => {
      throw new Error('nothing is made')
    },
  }

  const edit = { update: [], remove: ['shape:group'], add: [] }
  const refused = { ok: false, reason: script_edit_refused.shapes }
  expect(edit_apply(editor as never, edit)).toEqual(refused)
})

test('a script edit that moves a group holding a locked shape changes nothing at all', () => {
  const shape = (id: string, parentId: string, isLocked: boolean) => {
    return { id, type: 'geo', parentId, isLocked, x: 0, props: {}, meta: {} }
  }
  const shapes = new Map([
    ['shape:group', shape('shape:group', 'page:p', false)],
    ['shape:held', shape('shape:held', 'shape:group', true)],
  ])
  const editor = {
    getAncestorPageId: () => 'page:p',
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) =>
      new Set(
        ids.flatMap((id) => [
          id,
          ...[...shapes.values()].filter((s) => s.parentId === id).map((s) => s.id),
        ]),
      ),
    isShapeOrAncestorLocked: (s: { isLocked: boolean }) => s.isLocked,
    run: () => {
      throw new Error('nothing is made')
    },
  }

  const edit = { update: [{ id: 'shape:group', x: 99 }], remove: [], add: [] }
  const refused = { ok: false, reason: script_edit_refused.shapes }
  expect(edit_apply(editor as never, edit)).toEqual(refused)
})

test('a script edit that removes a locked arrow target changes nothing at all', () => {
  const shape = (id: string, isLocked: boolean) => {
    return { id, type: 'geo', isLocked, x: 0, props: {}, meta: {} }
  }
  const shapes = new Map([
    ['shape:held', shape('shape:held', false)],
    ['shape:arrow', shape('shape:arrow', true)],
  ])
  const editor = {
    getAncestorPageId: () => 'page:p',
    getCurrentPageId: () => 'page:p',
    getBindingsInvolvingShape: (id: string) =>
      id === 'shape:held' ? [{ fromId: 'shape:arrow', toId: 'shape:held' }] : [],
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    isShapeOrAncestorLocked: (s: { isLocked: boolean }) => s.isLocked,
    run: () => {
      throw new Error('nothing is made')
    },
  }

  const edit = { update: [], remove: ['shape:held'], add: [] }
  const refused = { ok: false, reason: script_edit_refused.shapes }
  expect(edit_apply(editor as never, edit)).toEqual(refused)
})

test('a script edit that reaches a shape on another page changes nothing at all', () => {
  const shape = (id: string, parentId: string) => {
    return { id, type: 'geo', parentId, isLocked: false, x: 0, props: {}, meta: {} }
  }
  const shapes = new Map([
    ['shape:here', shape('shape:here', 'page:p')],
    ['shape:away', shape('shape:away', 'page:q')],
  ])
  const editor = {
    getAncestorPageId: (s: { parentId: string }) => s.parentId,
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    isShapeOrAncestorLocked: () => false,
    run: () => {
      throw new Error('nothing is made')
    },
  }

  const refused = { ok: false, reason: script_edit_refused.shapes }
  const moved = { update: [{ id: 'shape:here', x: 9 }, { id: 'shape:away', x: 9 }], remove: [] }
  const removed = { update: [], remove: ['shape:away'] }
  expect(edit_apply(editor as never, { ...moved, add: [] })).toEqual(refused)
  expect(edit_apply(editor as never, { ...removed, add: [] })).toEqual(refused)
})

test('a script with all its labels shown can still change them', () => {
  const labels = new Map<string, string>()
  for (let n = 0; n < 64; n += 1) labels.set(`shape:${n}`, 'before')
  labels_take(labels, 'shape:0', 'after')
  labels_take(labels, 'shape:new', 'more')
  expect(labels.get('shape:0')).toBe('after')
  expect(labels.has('shape:new')).toBe(false)
  labels_take(labels, 'shape:1', null)
  labels_take(labels, 'shape:new', 'more')
  expect(labels.get('shape:new')).toBe('more')
})

test('a script edit leaves a shape carrying a living sketch alone', async () => {
  const { sketch_read } = await import('../shared/living_sketch')
  const sketch = {
    source: 'board.end()',
    action: 'Arrange',
    roles: { Pad: ['shape:pad'] },
  }
  expect(sketch_read({ sketch })).not.toBeNull()
  const shape = (id: string, meta: Record<string, unknown>) => ({
    id, type: 'geo', parentId: 'page:p', isLocked: false, x: 0, props: {}, meta,
  })
  const shapes = new Map([
    ['shape:caption', shape('shape:caption', { sketch })],
    ['shape:pad', shape('shape:pad', {})],
  ])
  const editor = {
    getAncestorPageId: (s: { parentId: string }) => s.parentId,
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getBindingsInvolvingShape: () => [],
    isShapeOrAncestorLocked: (s: { isLocked: boolean }) => s.isLocked,
    run: () => {
      throw new Error('nothing is made')
    },
  }
  const edit = { update: [], remove: ['shape:caption'], add: [] }
  expect(edit_apply(editor as never, edit)).toEqual({
    ok: false,
    reason: script_edit_refused.shapes,
  })
})

test('a script stopped in one tab is neither allowed nor started again in another', async () => {
  const names = ['window', 'document', 'MutationObserver',
    'requestAnimationFrame', 'cancelAnimationFrame'] as const
  const prior = names.map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  const gone = () => {}
  const timers = { setTimeout: () => 0, clearTimeout: gone }
  const page = { ...timers, addEventListener: gone, removeEventListener: gone }
  const frame = () => ({
    isConnected: false, style: {}, contentWindow: null, setAttribute: () => {},
    remove() { this.isConnected = false },
  })
  const body = { append: (made: { isConnected: boolean }) => { made.isConnected = true } }
  const observer = class { observe() {} disconnect() {} }
  const made = { createElement: frame, body }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: made })
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: observer })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 1 })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: gone })
  try {
    const { BoardScripts } = await import('./board_scripts')
    const { script_key, script_read } = await import('../shared/board_script')
    const values = new Map<string, string>()
    const local = {
      getItem: (name: string) => values.get(name) ?? null,
      setItem: (name: string, value: string) => void values.set(name, value),
    }
    const keep = { choose: () => false, visibility: () => 'inherit' as const }
    const carry = (id: string, source: string) => ({
      id, type: 'geo', x: 0, y: 0, rotation: 0, props: {},
      meta: { [script_key]: { source } },
    })
    const first = carry('shape:first', 'board.end()')
    const second = carry('shape:second', 'board.hush()')
    const both = [first, second]
    const desk = {
      getCurrentPageShapes: () => both,
      getShape: (id: string) => both.find((one) => one.id === id),
      getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
      getShapeUtil: () => ({ getText: () => '' }),
      isShapeHidden: () => false,
      getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
      getContainer: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }),
      store: { listen: () => () => {} },
    } as never
    const key = 'tldraw-sync.scripts.board'
    const one = new BoardScripts('board', 'draw', keep, () => local)
    one.start(desk, first.id)
    const other = new BoardScripts('board', 'draw', keep, () => local)
    other.start(desk, first.id)
    one.stop(desk, first.id)
    const seeing = other.attach(desk, () => () => {}, () => () => {})
    expect(other.states.get().get(first.id)).toBe('idle')
    seeing()
    other.start(desk, second.id)
    const allowed = JSON.parse(values.get(key) ?? '[]') as string[]
    expect(activation(undefined, script_read(first.meta)!.hash, allowed)).toBe('idle')
    other.start(desk, first.id)
    expect(other.states.get().get(first.id)).toBe('running')
    expect(JSON.parse(values.get(key) ?? '[]') as string[])
      .toContain(script_read(first.meta)!.hash)
  } finally {
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('a script stopped in one tab stops in a tab already open', async () => {
  type Listener = (event: Record<string, unknown>) => void
  const listeners = new Set<Listener>()
  const document = {
    body: { append: (f: { isConnected: boolean }) => { f.isConnected = true } },
    createElement: () => ({ isConnected: false, style: {}, contentWindow: {},
      setAttribute() {}, remove() { this.isConnected = false } }),
  }
  const page = {
    document, setTimeout, clearTimeout,
    addEventListener: (name: string, run: Listener) => name === 'storage' && listeners.add(run),
    removeEventListener: (name: string, run: Listener) =>
      name === 'storage' && listeners.delete(run),
  }
  const prior = ['window', 'document', 'MutationObserver', 'requestAnimationFrame',
    'cancelAnimationFrame'].map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true,
    value: class { observe() {} disconnect() {} } })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 1 })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: () => {} })
  const values = new Map<string, string>()
  const pending: string[] = []
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if ((values.get(key) ?? null) === value) return
      values.set(key, value)
      pending.push(key)
    },
  }
  const shape = { id: 'shape:script', type: 'geo', parentId: 'page:page', x: 0, y: 0, rotation: 0,
    props: {}, meta: { script: { source: 'board.label("shape:a", "on")' } } }
  const desk = {
    getCurrentPageShapes: () => [shape],
    getShape: (id: string) => (id === shape.id ? shape : undefined),
    getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
    getShapeUtil: () => ({ getText: () => '' }),
    isShapeHidden: () => false, getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getContainer: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }),
    store: { listen: () => () => {} },
  } as never
  const keep = { choose: () => false, visibility: () => 'inherit' as const }
  try {
    const { BoardScripts } = await import('./board_scripts')
    const one = new BoardScripts('board', 'draw', keep, () => store)
    const other = new BoardScripts('board', 'draw', keep, () => store)
    const stopOne = one.attach(desk, () => () => {}, () => () => {})
    const stopOther = other.attach(desk, () => () => {}, () => () => {})
    const flush = () => {
      for (const key of pending.splice(0)) listeners.forEach((run) => run({ type: 'storage', key }))
    }
    one.start(desk, shape.id)
    flush()
    other.start(desk, shape.id)
    expect(one.states.get().get(shape.id)).toBe('running')
    expect(other.states.get().get(shape.id)).toBe('running')
    one.stop(desk, shape.id)
    flush()
    expect(one.states.get().get(shape.id)).toBe('idle')
    expect(other.states.get().get(shape.id)).toBe('idle')
    stopOne(); stopOther()
  } finally {
    for (const [key, held] of prior) {
      held ? Object.defineProperty(globalThis, key, held) : Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a script edit that adds more shapes than a page holds changes nothing', () => {
  const shapes = new Map<string, Record<string, unknown>>([
    ['shape:one', { id: 'shape:one', type: 'geo', x: 0, y: 0, props: {}, meta: {} }],
    ['shape:two', { id: 'shape:two', type: 'geo', x: 0, y: 0, props: {}, meta: {} }],
  ])
  let made = 0
  const full = () => shapes.size >= 2
  const editor = {
    getAncestorPageId: () => 'page:p',
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getBindingsInvolvingShape: () => [],
    isShapeOrAncestorLocked: () => false,
    getCurrentPageShapeIds: () => new Set(shapes.keys()),
    canCreateShapes: (given: unknown[]) => given.length + shapes.size <= 2,
    options: { maxShapesPerPage: 2 },
    markHistoryStoppingPoint() {},
    store: { schema: { types: { shape: { validate() {} } } } },
    run: (fn: () => void) => fn(),
    updateShape: (partial: Record<string, unknown>) => {
      const id = String(partial.id)
      shapes.set(id, { ...shapes.get(id), ...partial })
    },
    deleteShapes: (ids: string[]) => {
      for (const id of ids) shapes.delete(id)
    },
    createShape: (partial: Record<string, unknown>) => {
      if (full()) return
      made += 1
      shapes.set(`shape:made-${made}`, { ...partial, meta: {} })
    },
  }
  const add = { type: 'geo' as const, x: 10, y: 10, text: 'new' }
  const refused = { ok: false, reason: script_edit_refused.shapes }
  const update = { id: 'shape:one', x: 50 }

  expect(edit_apply(editor as never, { update: [update], remove: [], add: [add] })).toEqual(refused)
  expect(shapes.get('shape:one')?.x).toBe(0)
  expect(shapes.size).toBe(2)
  expect(edit_apply(editor as never, { update: [update], remove: ['shape:two'], add: [add] }))
    .toEqual({ ok: true })
  expect(shapes.get('shape:one')?.x).toBe(50)
  expect(shapes.size).toBe(2)
})

test('a script reaches only shapes on the page in view', async () => {
  type Listener = (event: Record<string, unknown>) => void
  const listeners = new Set<Listener>()
  const frame = { isConnected: false, style: {}, contentWindow: {}, setAttribute() {}, remove() {} }
  const made = { body: { append: (one: { isConnected: boolean }) => { one.isConnected = true } },
    createElement: () => frame }
  const page = { addEventListener: (name: string, run: Listener) =>
    name === 'message' && listeners.add(run), removeEventListener: (name: string, run: Listener) =>
    name === 'message' && listeners.delete(run) }
  const put = { window: page, document: made, cancelAnimationFrame: () => {},
    requestAnimationFrame: (run: () => void) => { run(); return 1 } }
  const prior = Object.keys(put).map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(put))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  const { script_key } = await import('../shared/board_script')
  const { BoardScripts } = await import('./board_scripts')
  const { layer_read } = await import('./scripts_layer')
  const at = (id: string, parentId: string, source?: string) => ({
    id, type: 'geo', parentId, x: 0, y: 0, rotation: 0, opacity: 1, props: {},
    meta: source === undefined ? {} : { [script_key]: { source } },
  })
  const carrier = at('shape:script', 'page:here', 'board.end()')
  const here = at('shape:here', 'page:here')
  const away = at('shape:away', 'page:away')
  const all = [carrier, here, away]
  const boxes: Record<string, { minX: number; minY: number; maxY: number }> = {
    'shape:here': { minX: 0, minY: 0, maxY: 10 },
    'shape:away': { minX: 10, minY: 5, maxY: 45 },
  }
  const turned: string[] = []
  const editor = {
    getCurrentPageId: () => 'page:here', getCurrentPageShapes: () => [carrier, here],
    getAncestorPageId: (one: { parentId: string }) => one.parentId,
    getShape: (id: string) => all.find((one) => one.id === id),
    getShapePageBounds: (id: string) => boxes[id],
    getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }), isShapeHidden: () => false,
    getShapeUtil: () => ({ getText: () => '' }), getZoomLevel: () => 1,
    getViewportScreenBounds: () => ({ w: 800, h: 600 }),
    getCurrentToolId: () => 'select', getInstanceState: () => ({ isPenMode: false }),
    pageToViewport: ({ x, y }: { x: number; y: number }) => ({ x: x + 5, y: y + 5 }),
    setCurrentPage: (id: string) => { turned.push(id) },
  }
  const keep = { choose: () => false, visibility: () => 'inherit' as const }
  const scripts = new BoardScripts('board', 'draw', keep, () => null)
  try {
    scripts.start(editor as never, carrier.id)
    const send = (data: Record<string, unknown>) => {
      for (const run of [...listeners]) run({ type: 'message', source: frame.contentWindow, data })
    }
    send({ kind: 'label', id: away.id, text: 'Away' })
    expect(layer_read(editor as never, scripts).labels).toEqual([])
    send({ kind: 'hide', ids: [away.id] })
    send({ kind: 'grab', ids: [away.id] })
    send({ kind: 'pose', poses: [{ id: away.id, opacity: 0 }] })
    send({ kind: 'look', ids: [away.id] })
    expect(scripts.hidden.get().has(away.id)).toBe(false)
    expect(scripts.grabs().has(away.id)).toBe(false)
    expect(scripts.poses.opacity(editor as never, away.id)).toBe(1)
    expect(turned).toEqual([])
    send({ kind: 'label', id: here.id, text: 'Here' })
    expect(layer_read(editor as never, scripts).labels.map((one) => one.id)).toEqual([here.id])
  } finally {
    for (const [name, held] of prior) {
      held ? Object.defineProperty(globalThis, name, held)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('a failed script waits for a person even when its shape is restored', async () => {
  type Listener = (event: Record<string, unknown>) => void
  type Change = (entry: { changes: Record<string, unknown> }) => void
  const listeners = new Set<Listener>()
  const changes = new Set<Change>()
  const frame = { isConnected: false, style: {}, contentWindow: {}, srcdoc: '',
    setAttribute() {}, remove() { this.isConnected = false } }
  const document = {
    body: { append: (one: { isConnected: boolean }) => { one.isConnected = true } },
    createElement: () => frame,
  }
  const window = { setTimeout: (run: () => void) => { run(); return 0 }, clearTimeout: () => {},
    addEventListener: (name: string, run: Listener) => name === 'message' && listeners.add(run),
    removeEventListener: (name: string, run: Listener) =>
      name === 'message' && listeners.delete(run) }
  const put = { window, document, cancelAnimationFrame: () => {},
    requestAnimationFrame: () => 1, MutationObserver: class { observe() {} disconnect() {} } }
  const prior = Object.keys(put).map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(put))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  try {
    const { BoardScripts } = await import('./board_scripts')
    const { script_key, script_read } = await import('../shared/board_script')
    const shape = { id: 'shape:script', typeName: 'shape', type: 'geo', parentId: 'page:here',
      x: 0, y: 0, rotation: 0, opacity: 1, props: {},
      meta: { [script_key]: { source: 'throw new Error("boom")' } } }
    const shapes: Record<string, unknown>[] = [shape]
    const editor = {
      getCurrentPageId: () => 'page:here', getCurrentPageShapes: () => shapes,
      getShape: (id: string) => shapes.find((one) => one.id === id),
      getAncestorPageId: (one: { parentId: string }) => one.parentId,
      getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
      getShapeUtil: () => ({ getText: () => '' }), isShapeHidden: () => false,
      getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
      getContainer: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }),
      store: { listen: (run: Change) => { changes.add(run); return () => changes.delete(run) } },
    } as never
    const values = new Map<string, string>()
    const store = { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value) }
    const keep = { choose: () => false, visibility: () => 'inherit' as const }
    const scripts = new BoardScripts('board', 'draw', keep, () => store)
    const stop = scripts.attach(editor, () => () => {}, () => () => {})
    const hash = script_read(shape.meta)!.hash
    const pump = (diff: Record<string, unknown>) => {
      for (const run of [...changes]) run({ changes: diff })
    }
    scripts.start(editor, shape.id)
    for (const run of [...listeners])
      run({ source: frame.contentWindow, data: { kind: 'failed', message: 'boom' } })
    expect(scripts.states.get().get(shape.id)).toEqual({ failed: 'boom', hash })
    shapes.length = 0
    pump({ added: {}, updated: {}, removed: { [shape.id]: shape } })
    shapes.push(shape)
    pump({ added: { [shape.id]: shape }, updated: {}, removed: {} })
    expect(scripts.states.get().get(shape.id)).not.toBe('running')
    expect(JSON.parse(values.get('tldraw-sync.scripts.board') ?? '[]')).not.toContain(hash)
    scripts.start(editor, shape.id)
    expect(scripts.states.get().get(shape.id)).toBe('running')
    stop()
  } finally {
    for (const [name, held] of prior) {
      held ? Object.defineProperty(globalThis, name, held)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('a retired script acts on nothing while the changed source waits to settle', async () => {
  const listeners = new Set<(event: Record<string, unknown>) => void>()
  const changes = new Set<(entry: { changes: Record<string, unknown> }) => void>()
  const timers: (null | (() => void))[] = []
  const frame = { isConnected: false, style: {}, contentWindow: {}, setAttribute() {},
    remove() { this.isConnected = false } }
  const document = { body: { append: (one: { isConnected: boolean }) => {
    one.isConnected = true } }, createElement: () => frame }
  const window = {
    setTimeout: (run: () => void) => { timers.push(run); return timers.length },
    clearTimeout: (id: number) => { timers[id - 1] = null },
    addEventListener: (name: string, run: (event: Record<string, unknown>) => void) =>
      name === 'message' && listeners.add(run),
    removeEventListener: (name: string, run: (event: Record<string, unknown>) => void) =>
      name === 'message' && listeners.delete(run),
  }
  const put = { window, document, cancelAnimationFrame: () => {},
    requestAnimationFrame: () => 1, MutationObserver: class { observe() {} disconnect() {} } }
  const prior = Object.keys(put).map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(put))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  try {
    const { BoardScripts } = await import('./board_scripts')
    const { script_key } = await import('../shared/board_script')
    const shape = (source: string) => ({ id: 'shape:script', typeName: 'shape', type: 'geo',
      parentId: 'page:here', x: 0, y: 0, props: {}, meta: { [script_key]: { source } } })
    const old = shape('board.choose("view", "old")')
    const shapes = [old]
    const editor = {
      getCurrentPageId: () => 'page:here', getCurrentPageShapes: () => shapes,
      getShape: (id: string) => shapes.find((one) => one.id === id),
      getAncestorPageId: (one: { parentId: string }) => one.parentId,
      getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
      getShapeUtil: () => ({ getText: () => '' }), isShapeHidden: () => false,
      getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
      getContainer: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }),
      store: { listen: (run: (entry: { changes: Record<string, unknown> }) => void) => {
        changes.add(run); return () => changes.delete(run) } },
    } as never
    const values: Record<string, string> = {}
    const store = { getItem: (key: string) => values[key] ?? null,
      setItem: (key: string, value: string) => { values[key] = value } }
    const chosen: string[] = []
    const views = { choose: (_editor: unknown, control: string, value: string) => {
      chosen.push(`${control}=${value}`); return true }, visibility: () => 'inherit' as const }
    const scripts = new BoardScripts('board', 'draw', views, () => store)
    const stop = scripts.attach(editor, () => () => {}, () => () => {})
    const say = (data: Record<string, unknown>) =>
      [...listeners].forEach((run) => run({ source: frame.contentWindow, data }))
    scripts.start(editor, old.id)
    say({ kind: 'choose', control: 'view', value: 'here' })
    expect(chosen).toEqual(['view=here'])
    shapes[0] = shape('board.hush()')
    for (const run of [...changes]) {
      run({ changes: { added: {}, updated: { [old.id]: [old, shapes[0]] }, removed: {} } })
    }
    say({ kind: 'choose', control: 'view', value: 'stale' })
    expect(chosen).toEqual(['view=here'])
    for (const run of timers.splice(0)) if (run !== null) run()
    expect(scripts.states.get().get(old.id)).toBe('idle')
    stop()
  } finally {
    for (const [name, held] of prior) {
      held ? Object.defineProperty(globalThis, name, held)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
})

function page_watch_setup() {
  const prior = ['window', 'document', 'MutationObserver',
    'requestAnimationFrame', 'cancelAnimationFrame'].map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  class Observer {
    observe() {}
    disconnect() {}
  }
  const fake_window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fake_window })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { body: { append() {} }, createElement: () => ({
      contentWindow: {}, style: { cssText: '' }, srcdoc: '', tabIndex: -1,
      isConnected: true, setAttribute() {}, remove() { this.isConnected = false },
    }) },
  })
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: Observer })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 1 })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: () => {} })
  const listeners = new Map<unknown, { scope?: string }>()
  const now = { value: 'page:a' }
  const carrier = {
    id: 'shape:script', type: 'geo', parentId: 'page:a', x: 0, y: 0, rotation: 0,
    props: {}, meta: { script: { source: 'setInterval(() => {}, 1000)' } },
  }
  const layer = { querySelectorAll: () => [] }
  const editor = {
    getCurrentPageId: () => now.value,
    getAncestorPageId: (shape: { parentId: string }) => shape.parentId,
    getCurrentPageShapes: () => (now.value === 'page:a' ? [carrier] : []),
    getShape: (id: string) => (id === carrier.id ? carrier : undefined),
    getShapePageBounds: () => ({ minX: 0, minY: 0, maxX: 10, maxY: 10 }),
    getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
    getShapeUtil: () => ({ getText: () => '' }),
    isShapeHidden: () => false,
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getViewportScreenBounds: () => ({ w: 800, h: 600 }),
    getCurrentToolId: () => 'select',
    getInstanceState: () => ({ isPenMode: false }),
    getZoomLevel: () => 1,
    getContainer: () => ({ querySelector: () => layer }),
    store: {
      listen: (run: unknown, filters?: { scope?: string }) => {
        listeners.set(run, filters ?? {})
        return () => void listeners.delete(run)
      },
    },
  } as never
  const emit = (entry: unknown) => {
    for (const [run, filters] of listeners) {
      const want = filters.scope ?? 'all'
      if (want === 'all' || want === 'session') (run as (event: unknown) => void)(entry)
    }
  }
  const restore = () => {
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
  return { carrier, editor, emit, now, restore }
}

test('a running script stops when the screen turns to another page', async () => {
  const { BoardScripts } = await import('./board_scripts')
  const { carrier, editor, emit, now, restore } = page_watch_setup()
  const keep = { choose: () => false, visibility: () => 'inherit' as const }
  const scripts = new BoardScripts('board', 'draw', keep, () => null)
  const detach = scripts.attach(editor as never, () => () => {}, () => () => {})
  try {
    scripts.start(editor as never, carrier.id)
    expect(scripts.states.get().get(carrier.id)).toBe('running')
    now.value = 'page:b'
    emit({ changes: { added: {}, updated: {}, removed: {} }, source: 'user' })
    expect(scripts.states.get().get(carrier.id)).not.toBe('running')
  } finally {
    detach()
    restore()
  }
})
