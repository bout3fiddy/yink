// WebKit defers painting a whole SVG until the first canvas read. For a page of long
// notes this blocked the next tap for over a second. Draw flat pages in bounded layers
// in the same order, sharing one canvas. A frame, hierarchy or other custom rendering
// may depend on siblings or draw a separate background. Leave those to the SDK.
import { FileHelpers, PngHelpers, tlenv, type Box, type Editor, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { preview_turn } from './after_paint'
import { image_edge_pixels_max } from '../shared/constants'

// A few hundred shapes already finish in a fraction of a second. Only layer
// pages dense enough that paying for several font loads buys back a long stall.
const layer_threshold = 800
const layers_max = 4
const plain = new Set(['geo', 'text', 'arrow', 'line', 'draw', 'image'])

export function flat_page(editor: Editor, ids: TLShapeId[]): boolean {
  if (ids.length < layer_threshold) return false
  const parent = editor.getShape(ids[0]!)?.parentId
  if (!parent?.startsWith('page:')) return false
  const ordered = editor.getSortedChildIdsForParent(parent)
  if (ordered.length !== ids.length) return false
  const wanted = new Set(ids)
  for (const id of ordered) {
    const shape = editor.getShape(id)
    if (!wanted.has(id) || !shape || !plain.has(shape.type) || editor.isShapeHidden(shape)) {
      return false
    }
    if (editor.getSortedChildIdsForParent(id).length) return false
  }
  return true
}

// Read the SDK's finished SVG once, while it is still mounted. Keep its exact
// stacking order, viewport, shared styles and font definitions in every layer.
// Only the first layer paints the background.
function layers_of(svg: SVGSVGElement) {
  const all = Array.from(svg.children)
  const shared = all.filter((el) => el.localName === 'defs' || el.localName === 'style')
  const shapes = all.filter((el) => !shared.includes(el))
  const count = Math.ceil(shapes.length / layers_max)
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
  if (!tlenv.isSafari || options.bounds || !flat_page(editor, ids)) {
    return editor.toImage(ids, options)
  }
  const image = await editor.getSvgElement(ids, options)
  options.signal?.throwIfAborted()
  if (!image) throw new Error('Empty image')
  const layers = layers_of(image.svg)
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
    const images = await Promise.all(layers.map(load_svg))
    // As in the SDK, let WebKit load the embedded fonts. All layers share one wait.
    await new Promise((done) => setTimeout(done, 250))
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

async function load_svg(svg: string) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  const source = new Blob([svg], { type: 'image/svg+xml' })
  const data = await FileHelpers.blobToDataUrl(source)
  await new Promise<void>((done, fail) => {
    image.onload = () => done()
    image.onerror = fail
    image.src = data
  })
  return image
}
