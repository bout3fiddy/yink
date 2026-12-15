import { expect, test } from 'bun:test'
import { toRichText, type Editor, type TLShapeId } from 'tldraw'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { export_lane } from './export_lane'
import { preview_images, preview_layers, preview_parts } from './preview_layers'

const ids = Array.from({ length: 1057 }, (_, index) => ('shape:' + index) as TLShapeId)
function drawing(type = 'text', hidden = false, children = false) {
  return {
    getShape: () => ({ type, parentId: 'page:a', props: {} }),
    getShapeUtil: () => ({ getText: () => '' }),
    isShapeHidden: () => hidden,
    getSortedChildIdsForParent: (id: string) =>
      id === 'page:a' ? ids : children ? ['shape:nested'] : [],
  } as unknown as Editor
}

test('one complete flat page may use layers in any record insertion order', () => {
  expect(preview_layers(drawing(), ids.slice().reverse())).toBe(12)
})

test('custom rendering, hierarchy, incomplete sets and hidden shapes keep native export', () => {
  for (const type of ['frame', 'group', 'video', 'future']) {
    expect(preview_layers(drawing(type), ids)).toBe(0)
  }
  expect(preview_layers(drawing('text', true), ids)).toBe(0)
  expect(preview_layers(drawing('text', false, true), ids)).toBe(0)
  expect(preview_layers(drawing(), ids.slice(1))).toBe(0)
  expect(preview_layers(drawing(), ids.slice(1, 3))).toBe(0)
})

function notes_page(type: string, richText: unknown) {
  const notes = ids.slice(0, 120)
  const editor = drawing(type)
  const shape = { type, parentId: 'page:a', props: { richText } }
  editor.getSortedChildIdsForParent = (id) => id === 'page:a' ? notes : []
  editor.getShape = (() => shape) as unknown as Editor['getShape']
  editor.getShapeUtil = () => { throw new Error('counting letters rebuilt the text') }
  return { editor, notes }
}

for (const type of ['text', 'geo', 'arrow']) {
  test(type + ' can carry long notes without formatting every label', () => {
    const { editor, notes } = notes_page(type, toRichText('x'.repeat(1750)))
    expect(preview_layers(editor, notes)).toBeGreaterThan(4)
    expect(preview_layers(editor, notes.slice(1))).toBe(0)
    const short = notes_page(type, toRichText('a short caption'))
    expect(preview_layers(short.editor, notes)).toBe(0)
  })
}

test('count long notes across marked text, paragraphs and nested list items', () => {
  const value = { type: 'text', text: 'word '.repeat(60), marks: [{ type: 'bold' }] }
  const line = { type: 'paragraph', content: [value, value] }
  const item = { type: 'listItem', content: [line, line, line] }
  const rich = { type: 'doc', content: [{ type: 'bulletList', content: [item] }] }
  const { editor, notes } = notes_page('text', rich)
  expect(preview_layers(editor, notes)).toBeGreaterThan(4)
})

test('a very wide or deep label takes the bounded preview path', () => {
  const leaf = { type: 'text', text: 'a' }
  let deep: object = leaf
  for (let i = 0; i < 10_000; i++) deep = { type: 'nested', content: [deep] }
  for (const rich of [deep, { content: Array(10_000).fill(leaf) }]) {
    const { editor, notes } = notes_page('text', rich)
    expect(preview_layers(editor, notes)).toBeGreaterThan(4)
  }
})

function fake_layer() {
  const reader = {
    result: 'data:image/svg+xml;base64,YQ==',
    onload: null as null | (() => void),
    onerror: null as null | (() => void),
    onabort: null as null | (() => void),
    aborted: false,
    readAsDataURL() {},
    abort() { this.aborted = true },
  }
  const sources: string[] = []
  const image = {
    onload: null as null | (() => void),
    onerror: null as null | (() => void),
    set src(value: string) { sources.push(value) },
    removed: false,
    removeAttribute(key: string) { this.removed = key === 'src' },
  }
  return { reader, image, sources }
}

function loading() {
  const layers = [fake_layer(), fake_layer()]
  let index = 0
  const make = () => layers[index++] as unknown as { image: HTMLImageElement; reader: FileReader }
  const time = new VirtualTime()
  const controller = new AbortController()
  const run = () => preview_images(['a', 'b'], controller.signal, make, time)
  return { layers, time, controller, run }
}

for (const stage of ['conversion', 'image', 'fonts', 'failure', 'stalled']) {
  test('an interrupted layer releases every sibling and the lane during ' + stage, async () => {
    const { layers, time, controller, run } = loading()
    const editor = {}
    let result = 'pending'
    const first = export_lane(run, editor).then(() => result = 'drawn', () => result = 'stopped')
    let next = false
    const second = export_lane(async () => { next = true }, editor)
    const late = layers[0]!.reader.onload!
    if (stage !== 'conversion') {
      for (const layer of layers) layer.reader.onload!()
      await microtasks_drain()
    }
    if (stage === 'fonts') {
      for (const layer of layers) layer.image.onload!()
      await microtasks_drain()
    }
    expect(next).toBe(false)
    if (stage === 'failure') layers[0]!.image.onerror!()
    else if (stage === 'stalled') time.run_next(time.now_ms() + 60_000)
    else controller.abort()
    late()
    await microtasks_drain()
    expect(result).toBe('stopped')
    expect(next).toBe(true)
    await Promise.all([first, second])
    for (const { reader, image, sources } of layers) {
      expect(reader.onload).toBeNull()
      expect(image.onload).toBeNull()
      expect(image.onerror).toBeNull()
      expect(image.removed).toBe(true)
      if (stage === 'conversion') {
        expect(reader.aborted).toBe(true)
        expect(sources).toEqual([])
      }
    }
    expect(time.run_next(time.now_ms() + 60_000)).toBe(false)
  })
}

test('layers share a single font wait and keep the original paint order', async () => {
  const { layers, run, time } = loading()
  const result = run()
  for (const layer of layers) layer.reader.onload!()
  await microtasks_drain()
  for (const layer of [...layers].reverse()) layer.image.onload!()
  await microtasks_drain()
  expect(time.run_next(time.now_ms() + 249)).toBe(false)
  expect(time.run_next(time.now_ms() + 1)).toBe(true)
  expect(await result).toEqual(layers.map(({ image }) => image as unknown as HTMLImageElement))
  expect(time.run_next(time.now_ms() + 60_000)).toBe(false)
})

test('archive paragraphs do not share one paint with nine other long notes', () => {
  const { editor, notes } = notes_page('text', toRichText('a'.repeat(1750)))
  const parts = preview_layers(editor, notes)
  expect(Math.ceil(notes.length / parts)).toBeLessThanOrEqual(2)
})

for (const cancel of [true, false]) {
  test('SVG layers are produced and decoded only one group ahead, cancel ' + cancel, async () => {
    const stop = new AbortController()
    const active = new Set<string>()
    const played: string[] = []
    const all = Array.from({ length: 19 }, (_, i) => String(i))
    let maximum = 0
    function* generate() {
      for (const id of all) {
        active.add(id)
        maximum = Math.max(active.size, maximum)
        yield id
      }
    }
    const load = async (group: string[]) => group.map((src) => ({
      src,
      removeAttribute: () => active.delete(src),
    } as unknown as HTMLImageElement))
    for await (const part of preview_parts(generate(), stop.signal, load)) {
      played.push(part.src)
      if (cancel && played.length === 2) {
        stop.abort()
        break
      }
    }
    expect(maximum).toBeLessThanOrEqual(4)
    expect(played).toEqual(cancel ? all.slice(0, 2) : all)
    expect(active.size).toBe(0)
  })
}

test('refill a freed slot while drawing and release a late load after cancellation', async () => {
  const started: string[] = []
  const active = new Set<string>()
  const gate = Promise.withResolvers<void>()
  const load = async (group: string[]) => {
    started.push(...group)
    if (group.includes('e')) await gate.promise
    return group.map((src) => {
      active.add(src)
      return { src, removeAttribute: () => active.delete(src) } as unknown as HTMLImageElement
    })
  }
  const signal = new AbortController()
  const parts = preview_parts(['a', 'b', 'c', 'd', 'e', 'f'], signal.signal, load)
  await parts.next()
  expect(started).toEqual(['a', 'b', 'c', 'd'])
  await parts.next()
  expect(started).toEqual(['a', 'b', 'c', 'd', 'e'])
  signal.abort()
  await parts.return()
  gate.resolve()
  await microtasks_drain()
  expect(active.size).toBe(0)
})

test('a medium page can stall a phone too, and larger pages bound each readback', () => {
  for (const count of [240, 520, 1057]) {
    const editor = drawing()
    const shapes = ids.slice(0, count)
    editor.getSortedChildIdsForParent = (id) => id === 'page:a' ? shapes : []
    const layers = preview_layers(editor, shapes)
    expect(layers).toBeGreaterThan(1)
    expect(Math.ceil(count / layers)).toBeLessThanOrEqual(96)
  }
})
