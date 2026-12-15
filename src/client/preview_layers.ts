// WebKit defers painting a whole SVG until the first canvas read. For a page of long
// notes this blocked the next tap for over a second. Draw flat pages in bounded layers
// in the same order, sharing one canvas. A frame, hierarchy or other custom rendering
// may depend on siblings or draw a separate background. Leave those to the SDK.
import { PngHelpers, tlenv, type Box, type Editor, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { time_real, type Time } from '../shared/time'
import { preview_turn } from './after_paint'
import { image_edge_pixels_max } from '../shared/constants'

// The first read of 120 long notes can cost more than a thousand short
// labels. Count text beyond a short label, including text on boxes and arrows.
const dense_shapes = 800
const long_text = 48_000
const layers_max = 12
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
  return ids.length >= dense_shapes ? 4 : 0
}

// Read the SDK's finished SVG once, while it is still mounted. Keep its exact
// stacking order, viewport, shared styles and font definitions in every layer.
// Only the first layer paints the background.
function layers_of(svg: SVGSVGElement, limit: number) {
  const all = Array.from(svg.children)
  const shared = all.filter((el) => el.localName === 'defs' || el.localName === 'style')
  const shapes = all.filter((el) => !shared.includes(el))
  const count = Math.ceil(shapes.length / limit)
  const serializer = new XMLSerializer()
  const layers: string[] = []
  for (let first = 0; first < shapes.length; first += count) {
    const layer = svg.cloneNode(false) as SVGSVGElement
    if (first) layer.style.removeProperty('background-color')
    for (const child of [...shared, ...shapes.slice(first, first + count)]) {
      layer.appendChild(child.cloneNode(true))
    }
    layers.push(serializer.serializeToString(layer))
  }
  assert(layers.length <= layers_max, 'a bounded number of images are in memory')
  return layers
}

type Options = {
  background: boolean
  padding: number
  scale?: number
  pixelRatio: number
  format: 'png'
  bounds?: Box
  signal?: AbortSignal
}

export async function preview_draw(editor: Editor, ids: TLShapeId[], options: Options) {
  const limit = tlenv.isSafari && !options.bounds ? preview_layers(editor, ids) : 0
  if (!limit) return editor.toImage(ids, options)
  const image = await editor.getSvgElement(ids, options)
  options.signal?.throwIfAborted()
  if (!image) throw new Error('Empty image')
  const layers = layers_of(image.svg, limit)
  if (!layers.length) throw new Error('Empty drawing')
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
    const images = await preview_images(layers, options.signal)
    for (const part of images) {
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
    assert(layers.length > 0 && layers.length <= layers_max, 'a bounded preview')
    const parts = layers.map(() => make())
    let remaining = parts.length
    let ended = false
    const stop = () => finish(false)
    let timer = time.timeout_set(stop, layer_wait_ms_max)
    signal?.addEventListener('abort', stop)
    function finish(loaded: boolean) {
      if (ended) return
      ended = true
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
        if (ended) return
        reader.onerror = reader.onabort = image.onerror = stop
        reader.onload = () => {
          if (ended) return
          if (typeof reader.result !== 'string') return stop()
          image.src = reader.result
        }
        image.crossOrigin = 'anonymous'
        image.onload = () => {
          if (ended) return
          image.onload = null
          if (--remaining > 0) return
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
