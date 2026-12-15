// Check the result outside the timed visits. Ask the same editor to draw the whole
// page once with the pinned SDK, then compare the uploaded pixels at full resolution.
import type { Page } from '@playwright/test'
import type { TLPageId } from 'tldraw'
import {
  image_edge_pixels_max,
  image_padding_px,
  image_scale_max,
} from '../../src/shared/constants'
import { canvas_editor } from '../canvas_editor'

export async function preview_pixels(page: Page, id: string) {
  const editor = await canvas_editor(page)
  const options = { id, image_edge_pixels_max, image_padding_px, image_scale_max }
  const pair = await editor.evaluateHandle(async (editor, options) => {
    const padding = options.image_padding_px
    const box = editor.getCurrentPageBounds()!
    const edge = Math.max(box.w, box.h) + 2 * padding
    const pixelRatio = Math.min(options.image_scale_max, options.image_edge_pixels_max / edge)
    const request = await fetch('/api/drawing.png?session=' + options.id)
    if (!request.ok) throw new Error('The board has no current drawing.')
    const actual = await createImageBitmap(await request.blob())
    const ids = [...editor.getCurrentPageShapeIds()]
    const original = await editor.toImage(ids, {
      format: 'png',
      background: true,
      padding,
      pixelRatio,
    })
    const expected = await createImageBitmap(original.blob)
    return { actual, expected }
  }, options)
  return pair.evaluate(compare_pixels)
}

// The first page in the archive holds long paragraphs. Compare its
// transparent PNG to the unsplit export, after timing all ten uploads.
export async function thumbnail_pixels(page: Page, address: string) {
  const editor = await canvas_editor(page)
  const pair = await editor.evaluateHandle(async (editor, address) => {
    const id = new URL(address).searchParams.get('page') as TLPageId
    const request = await fetch(address)
    if (!request.ok) throw new Error('Missing thumbnail')
    const actual = await createImageBitmap(await request.blob())
    const ids = editor.getSortedChildIdsForParent(id)
    const bounds = editor.getShapeMaskedPageBounds(ids[0]!)!.clone()
    for (const shape of ids.slice(1)) bounds.union(editor.getShapeMaskedPageBounds(shape)!)
    const padding = 24
    const edge = Math.max(bounds.w, bounds.h) + 2 * padding
    const original = await editor.toImage(ids, {
      format: 'png',
      background: false,
      padding,
      pixelRatio: 1,
      scale: Math.min(1, 480 / edge),
    })
    const expected = await createImageBitmap(original.blob)
    return { actual, expected }
  }, address)
  return pair.evaluate(compare_pixels)
}

function compare_pixels({ actual, expected }: { actual: ImageBitmap; expected: ImageBitmap }) {
  const { width, height } = expected
  if (actual.width !== width || actual.height !== height) throw new Error('Image size changed')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  const read = (bitmap: ImageBitmap) => {
    context.clearRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    return context.getImageData(0, 0, width, height).data
  }
  const a = read(actual)
  const b = read(expected)
  let different = 0
  let largest = 0
  let ink = 0
  for (let n = 0; n < a.length; n += 4) {
    if (b[n + 3]! > 0 && b[n]! < 200) ink++
    let delta = 0
    for (let i = n; i < n + 4; i++) delta = Math.max(delta, Math.abs(a[i]! - b[i]!))
    if (delta) different++
    largest = Math.max(largest, delta)
  }
  return { width, height, ink, different, largest }
}
