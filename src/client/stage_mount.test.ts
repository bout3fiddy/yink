import { expect, mock, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { Box, TLDOCUMENT_ID, type Editor, type TLShape } from 'tldraw'
import { transformed } from '../../tests/latency_transform'

mock.module('@tldraw/assets/imports.vite', () => ({ getAssetUrlsByImport: () => ({}) }))
const { export_lane } = await import('./export_lane')
const { NativeViewChoice } = await import('./native_view_choice')
const { canvas_image, container_watch } = await import('./stage_mount')

test('a queued whole-board export renders at rest without holding rest across awaits', async () => {
  const views = new NativeViewChoice()
  const document_record = {
    id: TLDOCUMENT_ID,
    typeName: 'document',
    meta: { view_controls: [{ id: 'view', kind: 'toggle', label: 'View of the drawing' }] },
  }
  const bounds_seen: string[] = []
  const draw_seen: string[] = []
  let finish_image!: () => void
  const editor = {
    store: { get: () => document_record },
    getCurrentPageShapeIds: () => new Set(['shape:a']),
    getCurrentPageShapes: () => [{ id: 'shape:a', type: 'geo', meta: {} }] as unknown as TLShape[],
    isShapeOfType: (shape: TLShape, type: string) => shape.type === type,
    getCurrentPageBounds: () => {
      bounds_seen.push(views.effect(editor as unknown as Editor)!.state.view!)
      return new Box(0, 0, 10, 10)
    },
    toImage: (ids: readonly string[]) => {
      draw_seen.push(views.effect(editor as unknown as Editor)!.state.view!)
      expect(ids).toEqual(['shape:a'])
      return new Promise((done) => {
        finish_image = () => done({ blob: new Blob(['png']) })
      })
    },
  } as unknown as Editor

  expect(views.choose(editor, 'view', 'on')).toBe(true)

  // Occupy the shared export lane (as page_thumbs does), then queue canvas_image behind it.
  let release_thumb!: () => void
  const held = new Promise<null>((done) => {
    release_thumb = () => done(null)
  })
  const thumb = export_lane(() => held, editor)
  const pending = canvas_image(editor, undefined, views)

  // While queued, the chosen view stays in effect and other at_rest renders can still run.
  expect(views.effect(editor)?.state.view).toBe('on')
  expect(views.at_rest(() => views.effect(editor)?.state.view)).toBe('off')
  expect(views.effect(editor)?.state.view).toBe('on')

  release_thumb()
  await thumb
  await Promise.resolve()

  // Bounds and toImage both started in the rest view, and the live view returned to chosen
  // before the async PNG encoding even resolved.
  expect(bounds_seen.length).toBeGreaterThan(0)
  expect(bounds_seen.every((view) => view === 'off')).toBe(true)
  expect(draw_seen).toEqual(['off'])
  expect(views.effect(editor)?.state.view).toBe('on')
  expect(views.at_rest(() => views.effect(editor)?.state.view)).toBe('off')

  finish_image()
  const bytes = await pending
  expect(bytes instanceof Uint8Array).toBe(true)
  expect(views.effect(editor)?.state.view).toBe('on')
})

test('a whole-board export runs exportToSvg at rest after fonts without holding rest', async () => {
  const methods = transformed('editor/Editor', 'image-signal')
  const start = methods.indexOf('  async getSvgElement(')
  const end = methods.indexOf('  async toImageDataUrl(', start)
  const sdk = 'class Editor {' + methods.slice(start, end) + '}'

  const views = new NativeViewChoice()
  const record = {
    id: TLDOCUMENT_ID,
    typeName: 'document',
    meta: { view_controls: [{ id: 'view', kind: 'toggle', label: 'View' }] },
  }
  const seen: Array<string | undefined> = []
  let fonts_ready!: () => void
  let png_ready!: () => void
  const fonts = new Promise<void>((done) => (fonts_ready = done))
  const png = new Promise<{ blob: Blob }>((done) => {
    png_ready = () => done({ blob: new Blob(['png']) })
  })
  const sdk_editor = runInNewContext(sdk + '\nnew Editor()', {
    toShapeIds: (ids: string[]) => ids,
    exportToSvg: async () => {
      seen.push(views.effect(editor)?.state.view)
      await Promise.resolve()
      return { svg: {}, width: 10, height: 10, trimPadding: 0 }
    },
    XMLSerializer: class { serializeToString() { return '<svg />' } },
    exhaustiveSwitchError: () => { throw new Error('unexpected format') },
    getSvgAsImageWithOptions: () => png,
  })
  sdk_editor.options = { maxFontsToLoadBeforeRender: 8 }
  sdk_editor.fonts = { loadRequiredFontsForCurrentPage: () => fonts }

  const editor = {
    store: { get: () => record },
    getCurrentPageShapeIds: () => new Set(['shape:a']),
    getCurrentPageShapes: () => [{ id: 'shape:a', type: 'geo', meta: {} }] as unknown as TLShape[],
    isShapeOfType: (shape: TLShape, type: string) => shape.type === type,
    getCurrentPageBounds: () => new Box(0, 0, 10, 10),
    toImage: sdk_editor.toImage.bind(sdk_editor),
  } as unknown as Editor

  expect(views.choose(editor, 'view', 'on')).toBe(true)
  const pending = canvas_image(editor, undefined, views)

  // While fonts are loading, the live view stays chosen and choose() still works.
  expect(views.effect(editor)?.state.view).toBe('on')
  expect(views.choose(editor, 'view', 'on')).toBe(true)

  fonts_ready()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()

  // exportToSvg ran at rest, and the chosen view is already restored before PNG encoding finishes.
  expect(seen).toEqual(['off'])
  expect(views.effect(editor)?.state.view).toBe('on')
  expect(views.choose(editor, 'view', 'on')).toBe(true)

  png_ready()
  const bytes = await pending
  expect(bytes instanceof Uint8Array).toBe(true)
  expect(views.effect(editor)?.state.view).toBe('on')
})

test('whole-board agent PNGs and rest visibility exclude unapproved guest shapes', async () => {
  const views = new NativeViewChoice()
  const guest = {
    id: 'shape:guest',
    type: 'geo',
    meta: { guest: { id: '0123456789abcdef', name: 'Visitor' } },
  } as unknown as TLShape
  const owner = { id: 'shape:owner', type: 'geo', meta: {} } as unknown as TLShape
  let rendered: readonly string[] = []
  const editor = {
    store: { get: () => ({ id: TLDOCUMENT_ID, typeName: 'document', meta: {} }) },
    getCurrentPageShapeIds: () => new Set([guest.id, owner.id]),
    getCurrentPageShapes: () => [guest, owner],
    getCurrentPageBounds: () => new Box(0, 0, 100, 100),
    isShapeOfType: (shape: TLShape, type: string) => shape.type === type,
    toImage: (ids: readonly string[]) => {
      rendered = ids
      return Promise.resolve({ blob: new Blob(['png']) })
    },
  } as unknown as Editor

  expect(views.visibility(guest, editor)).toBe('inherit')
  expect(views.at_rest(() => views.visibility(guest, editor))).toBe('hidden')
  expect(views.at_rest(() => views.visibility(owner, editor))).toBe('inherit')
  expect(views.visibility(guest, editor)).toBe('inherit')

  await canvas_image(editor, undefined, views)
  expect(rendered).toEqual([owner.id])
})

test('container_watch updates viewport bounds on resize except while chat edge drags', () => {
  const previous = globalThis.ResizeObserver
  const seen = {
    callback: null as ResizeObserverCallback | null,
    observed: null as unknown,
    disconnected: false,
  }
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      seen.callback = cb
    }
    observe(target: Element) {
      seen.observed = target
    }
    unobserve() {}
    disconnect() {
      seen.disconnected = true
    }
  }
  try {
    const board = { dataset: {} as Record<string, string | undefined> }
    const container = { closest: (selector: string) => (selector === '.board' ? board : null) }
    const calls: unknown[] = []
    const editor = {
      getContainer: () => container,
      updateViewportScreenBounds: (node: unknown) => calls.push(node),
    } as unknown as Editor

    const stop = container_watch(editor)
    expect(seen.observed).toBe(container)
    seen.callback!([], {} as ResizeObserver)
    expect(calls).toEqual([container])

    board.dataset.resizing = 'true'
    seen.callback!([], {} as ResizeObserver)
    expect(calls).toHaveLength(1)

    delete board.dataset.resizing
    seen.callback!([], {} as ResizeObserver)
    expect(calls).toHaveLength(2)

    stop()
    expect(seen.disconnected).toBe(true)
  } finally {
    globalThis.ResizeObserver = previous
  }
})
