import { expect, test } from 'bun:test'
import { Mat } from 'tldraw'
import { BoardScripts } from './board_scripts'
import { SketchRun } from './sketch_run'
import { Tones } from './script_tones'
function setup() {
  const frames: any[] = []
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const waiting: (() => void)[] = []
  const doc = {
    body: { append: (frame: { isConnected: boolean }) => { frame.isConnected = true } },
    createElement: () => {
      const frame: any = { isConnected: false, style: {}, setAttribute() {}, contentWindow: {},
        remove() { frame.isConnected = false } }
      frames.push(frame)
      return frame
    },
    addEventListener() {}, removeEventListener() {},
  }
  const win = { setTimeout: () => 1, clearTimeout() {}, removeEventListener() {},
    addEventListener(name: string, run: (event: unknown) => void) {
      listeners.set(name, new Set([...(listeners.get(name) ?? []), run]))
    } }
  const globals: [string, unknown][] = [['window', win], ['document', doc],
    ['MutationObserver', class { observe() {} disconnect() {} }],
    ['requestAnimationFrame', (run: () => void) => { waiting.push(run); return waiting.length }],
    ['cancelAnimationFrame', () => {}], ['CSS', { escape: (text: string) => text }]]
  for (const [name, value] of globals) {
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  const shape = (id: string) => ({ id, typeName: 'shape', type: 'frame', parentId: 'page:here',
    x: 0, y: 0, rotation: 0, opacity: 1, isLocked: false, props: {}, meta: {} })
  const owner = shape('shape:caption'), pad = shape('shape:pad'), shapes = [owner, pad]
  const editor = {
    getCurrentPageId: () => 'page:here', getCurrentPageShapes: () => shapes,
    getCurrentPageShapesSorted: () => shapes, getShape: (id: string) =>
      shapes.find((one) => one.id === id), getSelectedShapeIds: () => [],
    getAncestorPageId: () => 'page:here', getShapeAncestors: () => [],
    getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
    getShapePageTransform: () => Mat.Identity(), getShapePageBounds: () => undefined,
    getShapeUtil: () => ({ getText: () => '' }), isShapeHidden: () => false,
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getContainer: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }),
    store: { listen: () => () => {} },
  } as never
  const scripts = new BoardScripts('board', 'draw', { choose: () => false,
    visibility: () => 'inherit' as const }, () => null)
  const detach = scripts.attach(editor, () => () => {}, () => () => {})
  const sketch = { source: '', action: 'Arrange', roles: new Map([['shape:pad', 'Pad']]),
    controls: new Set<string>(), starts: new Set<string>(), writable: new Set(['Pad']),
    gather: new Map<string, string>() }
  const run = new SketchRun(editor, scripts, owner.id, sketch, new Tones(), () => false)
  const say = (data: Record<string, unknown>) => {
    const frame = frames[frames.length - 1]
    for (const one of [...(listeners.get('message') ?? [])]) {
      one({ source: frame.contentWindow, data })
    }
    for (const step of waiting.splice(0)) step()
  }
  const restore = () => {
    run.stop()
    detach()
    for (const name of ['window', 'document', 'MutationObserver', 'requestAnimationFrame',
      'cancelAnimationFrame', 'CSS']) Reflect.deleteProperty(globalThis, name)
  }
  run.start()
  return { run, scripts, editor, pad, say, restore }
}
test('a sketch keeps its earlier poses after it discards a proposed move', () => {
  const { run, scripts, editor, pad, say, restore } = setup()
  try {
    say({ kind: 'pose', poses: [{ id: pad.id, x: 50, y: 50, opacity: 0.5 }] })
    say({ kind: 'edit', call: 1, edit: { update: [{ id: pad.id, x: 100 }] } })
    run.discard()
    say({})
    expect(scripts.poses.opacity(editor, pad.id)).toBe(0.5)
  } finally {
    restore()
  }
})

test('a held gathered mark leaves room for a free mark', async () => {
  const { sketch_inputs } = await import('./sketch_run')
  type Shape = {
    id: string
    typeName: string
    type: string
    parentId: string
    isLocked: boolean
    props: object
    meta: object
  }
  const shape = (id: string, type = 'text'): Shape => ({
    id, typeName: 'shape', type, parentId: 'page:here', isLocked: false, props: {}, meta: {},
  })
  const roles = new Map<string, string>([['shape:area', 'Area']])
  for (let n = 0; n < 126; n += 1) roles.set(`shape:pad${n}`, 'Pad')
  const shapes: Shape[] = [
    shape('shape:caption'),
    shape('shape:area'),
    ...Array.from(roles.keys()).filter((id) => id !== 'shape:area').map((id) => shape(id)),
    shape('shape:held', 'note'),
    shape('shape:free', 'note'),
  ]
  const boxes = new Map<string, object>([
    ['shape:area', { x: 0, y: 0, w: 100, h: 100, midX: 50, midY: 50 }],
    ['shape:held', { x: 0, y: 0, w: 10, h: 10, midX: 5, midY: 5 }],
    ['shape:free', { x: 20, y: 0, w: 10, h: 10, midX: 25, midY: 5 }],
  ])
  const editor = {
    getCurrentPageId: () => 'page:here',
    getCurrentPageShapesSorted: () => shapes,
    getShape: (id: string) => shapes.find((one) => one.id === id),
    getAncestorPageId: () => 'page:here',
    getShapeAncestors: () => [],
    getShapePageBounds: (given: string | Shape) =>
      boxes.get(typeof given === 'string' ? given : given.id),
    isShapeHidden: () => false,
  }
  const sketch = {
    source: '', action: 'Play', roles, controls: new Set<string>(), starts: new Set<string>(),
    writable: new Set<string>(), gather: new Map([['Pegs', 'Area']]),
  }
  const inputs = sketch_inputs(
    editor as never, 'shape:caption', sketch, (id) => id === 'shape:held',
  )
  expect(inputs).not.toBeNull()
  expect(inputs!.roles.get('shape:free')).toBe('Pegs')
  expect(inputs!.roles.has('shape:held')).toBe(false)
})


test('moving a caption refreshes a running read-only sketch', () => {
  const frames: { isConnected: boolean; contentWindow: object; remove(): void }[] = []
  const document_listeners: (() => void)[] = []
  const doc = {
    hidden: false,
    body: { append: (frame: { isConnected: boolean }) => { frame.isConnected = true } },
    createElement: () => {
      const frame = { isConnected: false, style: {}, setAttribute() {}, contentWindow: {},
        remove() { frame.isConnected = false } }
      frames.push(frame)
      return frame
    },
    addEventListener() {}, removeEventListener() {},
  }
  const win = { setTimeout: () => 1, clearTimeout() {}, removeEventListener() {},
    addEventListener() {} }
  const globals: [string, unknown][] = [
    ['window', win], ['document', doc],
    ['MutationObserver', class { observe() {} disconnect() {} }],
    ['requestAnimationFrame', () => 1], ['cancelAnimationFrame', () => {}],
    ['CSS', { escape: (text: string) => text }],
  ]
  for (const [name, value] of globals) {
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  const shape = (id: string) => ({ id, typeName: 'shape', type: 'text', parentId: 'page:here',
    x: 0, y: 0, rotation: 0, opacity: 1, isLocked: false, props: {}, meta: {} })
  const owner = shape('shape:caption')
  const pad = shape('shape:pad')
  const shapes = [owner, pad]
  let current = owner
  const editor = {
    getCurrentPageId: () => 'page:here', getCurrentPageShapes: () => shapes,
    getCurrentPageShapesSorted: () => shapes,
    getShape: (id: string) => id === owner.id ? current : pad, getSelectedShapeIds: () => [],
    getAncestorPageId: () => 'page:here', getShapeAncestors: () => [],
    getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
    getShapePageTransform: () => Mat.Identity(), getShapePageBounds: () => undefined,
    getShapeUtil: () => ({ getText: () => '' }), isShapeHidden: () => false,
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getContainer: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }),
    store: { listen: (run: () => void) => {
      document_listeners.push(run)
      return () => {}
    } },
    run: (work: () => void) => work(), selectNone() {},
  } as never
  const scripts = new BoardScripts('board', 'draw', {
    choose: () => false, visibility: () => 'inherit' as const,
  }, () => null)
  const sketch = { source: '', action: 'Play', roles: new Map([['shape:pad', 'Pad']]),
    controls: new Set<string>(), starts: new Set<string>(), writable: new Set<string>(),
    gather: new Map<string, string>() }
  const run = new SketchRun(editor, scripts, owner.id, sketch, new Tones(), () => false)
  try {
    run.start()
    current = { ...current, x: 120 }
    for (const listener of [...document_listeners]) listener()
    expect(run.notice.get()).toBe('')
  } finally {
    run.stop()
    for (const [name] of globals) Reflect.deleteProperty(globalThis, name)
  }
})
