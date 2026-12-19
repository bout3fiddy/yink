// WebKit defers painting a whole SVG until the first canvas read. For a page of long
// notes this blocked the next tap for over a second. Draw flat pages in bounded layers
// in the same order, sharing one canvas. A frame, hierarchy or other custom rendering
// may depend on siblings or draw a separate background. Leave those to the SDK.
import { PngHelpers, tlenv, type Box, type Editor, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { time_real, type Time } from '../shared/time'
import { preview_turn } from './after_paint'
import { image_edge_pixels_max } from '../shared/constants'

// A mixed 520-shape thumbnail held WebKit for half a second on its
// first readback, independently of the size of the output bitmap.
const dense_shapes = 180
const shapes_per_layer = 96
// Count text beyond a short label, including text on boxes and arrows.
const long_text = 48_000
const layers_max = 64
const batch_max = 4
const plain = new Set(['geo', 'text', 'arrow', 'line', 'draw', 'image'])

// Formatting every label just to ask its length took 190 ms across eight
// pages. Count stored text runs, with a bound on both work and stack space.
// An unusually complex label takes the same path as a long note.
const nodes_max = 2048
const short_label = 512

function long_letters(rich: unknown): number {
  const stack = [rich]
  let count = 0
  for (let seen = 1; stack.length; seen++) {
    const node = stack.pop() as { text?: unknown; content?: unknown } | null
    if (typeof node?.text === 'string') count += node.text.length
    if (count >= long_text + short_label) return long_text
    if (!Array.isArray(node?.content)) continue
    if (seen + stack.length + node.content.length > nodes_max) return long_text
    for (const child of node.content) stack.push(child)
  }
  return Math.max(0, count - short_label)
}

export function preview_layers(editor: Editor, ids: TLShapeId[]): number {
  if (ids.length < 2) return 0
  const parent = editor.getShape(ids[0]!)?.parentId
  if (!parent?.startsWith('page:')) return 0
  const ordered = editor.getSortedChildIdsForParent(parent)
  if (ordered.length !== ids.length) return 0
  const wanted = new Set(ids)
  let letters = 0
  for (const id of ordered) {
    const shape = editor.getShape(id)
    if (!wanted.has(id) || !shape || !plain.has(shape.type) || editor.isShapeHidden(shape)) {
      return 0
    }
    if (editor.getSortedChildIdsForParent(id).length) return 0
    if (letters < long_text && 'richText' in shape.props) {
      letters += long_letters(shape.props.richText)
    }
  }
  if (letters >= long_text) return layers_max
  if (ids.length < dense_shapes) return 0
  return Math.min(layers_max, Math.ceil(ids.length / shapes_per_layer))
}

// Read the SDK's finished SVG once, before React unmounts it. Keep its exact
// stacking order, viewport, shared styles and font definitions in every layer.
// Only the first layer paints the background.
function* layers_of(svg: SVGSVGElement, limit: number) {
  const all = Array.from(svg.children)
  const shared = all.filter((el) => el.localName === 'defs' || el.localName === 'style')
  const shapes = all.filter((el) => !shared.includes(el))
  const count = Math.ceil(shapes.length / limit)
  const serializer = new XMLSerializer()
  if (!shapes.length) throw new Error('Empty drawing')
  for (let first = 0; first < shapes.length; first += count) {
    const layer = svg.cloneNode(false) as SVGSVGElement
    if (first) layer.style.removeProperty('background-color')
    for (const child of [...shared, ...shapes.slice(first, first + count)]) {
      layer.appendChild(child.cloneNode(true))
    }
    yield serializer.serializeToString(layer)
  }
}

type Options = {
  background: boolean
  padding: number
  scale?: number
  pixelRatio: number
  format: 'png'
  bounds?: Box
  signal?: AbortSignal
  atRest?: <T>(render: () => T) => T
}

export async function preview_draw(editor: Editor, ids: TLShapeId[], options: Options) {
  const preview = { ...options, preview: true }
  const limit = tlenv.isSafari && !options.bounds ? preview_layers(editor, ids) : 0
  if (!limit) return editor.toImage(ids, preview)
  const image = await editor.getSvgElement(ids, preview)
  options.signal?.throwIfAborted()
  if (!image) throw new Error('Empty image')
  // The SDK unmounts the source on the next turn. Keep a single snapshot,
  // then serialize only the four layers about to be drawn.
  const layers = layers_of(image.svg.cloneNode(true) as SVGSVGElement, limit)
  // The uploader and list both discard a result on any intervening document
  // change, even an edit followed by Undo.
  const canvas = document.createElement('canvas')
  const width = Math.floor(image.width * options.pixelRatio)
  const height = Math.floor(image.height * options.pixelRatio)
  const edge = Math.max(width, height)
  assert(edge > 0 && edge <= image_edge_pixels_max, 'a preview fits its canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  try {
    for await (const part of preview_parts(layers, options.signal)) {
      options.signal?.throwIfAborted()
      context.drawImage(part, 0, 0, canvas.width, canvas.height)
      // Flush before yielding. Otherwise the PNG read pays for every layer at once.
      context.getImageData(0, 0, 1, 1)
      await new Promise<void>((done) => preview_turn(done))
    }
    options.signal?.throwIfAborted()
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
    if (!png) throw new Error('Missing PNG')
    const ratio = canvas.width / image.width
    const data = new DataView(await png.arrayBuffer())
    return { blob: PngHelpers.setPhysChunk(data, ratio, { type: 'image/png' }) }
  } finally {
    canvas.width = canvas.height = 0
  }
}

// Keep at most four layers prepared, including the one being painted.
// Refill one slot at a time so WebKit loads fonts while prior layers draw.
export async function* preview_parts(
  layers: Iterable<string>,
  signal?: AbortSignal,
  load = preview_images,
) {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const stop = () => controller.abort(signal?.reason)
  const pending: Promise<HTMLImageElement | null>[] = []
  const active = new Set<HTMLImageElement>()
  const stream = layers[Symbol.iterator]()
  const release = (image: HTMLImageElement) => {
    image.removeAttribute('src')
    active.delete(image)
  }
  async function prepare(layer: string) {
    try {
      const [image] = await load([layer], controller.signal)
      if (!image) throw new Error('Empty layer')
      if (controller.signal.aborted) release(image)
      else active.add(image)
      return image
    } catch (error) {
      controller.abort(error)
      return null
    }
  }
  const refill = () => {
    controller.signal.throwIfAborted()
    const item = stream.next()
    if (!item.done) pending.push(prepare(item.value))
  }
  signal?.addEventListener('abort', stop)
  try {
    for (let n = 0; n < batch_max; n++) refill()
    while (pending.length) {
      const image = await pending.shift()
      controller.signal.throwIfAborted()
      assert(image != null && active.size <= batch_max, 'a bounded preview')
      yield image
      release(image)
      refill()
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
    for (const image of active) release(image)
    stream.return?.()
  }
}

function layer_make() {
  return { reader: new FileReader(), image: new Image() }
}

// One lifetime for all the layers, including their conversion, image loads
// and WebKit's shared font wait. A single failure frees the other images too.
const layer_wait_ms_max = 20_000
const fonts_ms = 250

export function preview_images(
  layers: string[],
  signal?: AbortSignal,
  make = layer_make,
  time: Time = time_real,
): Promise<HTMLImageElement[]> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    assert(layers.length > 0 && layers.length <= batch_max, 'a bounded preview')
    const parts = layers.map(() => make())
    let remaining = parts.length
    let phase: 'loading' | 'fonts' | 'ended' = 'loading'
    const stop = () => finish(false)
    let timer = time.timeout_set(stop, layer_wait_ms_max)
    signal?.addEventListener('abort', stop)
    function finish(loaded: boolean) {
      if (phase === 'ended') return
      phase = 'ended'
      time.timeout_clear(timer)
      signal?.removeEventListener('abort', stop)
      for (const { reader, image } of parts) {
        reader.onload = reader.onerror = reader.onabort = null
        image.onload = image.onerror = null
        if (!loaded) {
          reader.abort()
          image.removeAttribute('src')
        }
      }
      if (loaded) resolve(parts.map(({ image }) => image))
      else reject(signal?.reason ?? new Error('Could not load preview'))
    }
    try {
      for (const [index, { reader, image }] of parts.entries()) {
        if (phase !== 'loading') return
        reader.onerror = reader.onabort = image.onerror = stop
        reader.onload = () => {
          if (phase !== 'loading') return
          if (typeof reader.result !== 'string') return stop()
          image.src = reader.result
        }
        image.crossOrigin = 'anonymous'
        image.onload = () => {
          if (phase !== 'loading') return
          image.onload = null
          if (--remaining > 0) return
          phase = 'fonts'
          time.timeout_clear(timer)
          timer = time.timeout_set(() => finish(true), fonts_ms)
        }
        reader.readAsDataURL(new Blob([layers[index]!], { type: 'image/svg+xml' }))
      }
    } catch {
      stop()
    }
  })
}
