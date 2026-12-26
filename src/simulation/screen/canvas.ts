// A canvas nobody sees: it takes every stroke, and answers what must be answered. Its picture is
// a plain image of its size.

import { png_of } from '../agents/picture'
import type { PageWindow } from './dom'

// The smallest PNG there is: one clear dot.
const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAC' +
  'hwGA60e6kgAAAABJRU5E' +
  'rkJggg=='
export const dot_bytes = Uint8Array.from(Buffer.from(dot, 'base64'))

const nothing = () => {}

// What a browser holds in one canvas at most, and what is not worth making here.
const side_max = 4096
type Sized = { readonly width: number; readonly height: number }

// Made once for each size. The bytes are only read.
const plain = new Map<string, Uint8Array>()
function picture_of({ width, height }: Sized): Uint8Array | null {
  const [w, h] = [Math.floor(width), Math.floor(height)]
  if (w < 1 || h < 1) return null
  if (w > side_max || h > side_max) return dot_bytes
  const name = `${w} ${h}`
  const made = plain.get(name) ?? png_of(w, h, [w % 256, h % 256, 0])
  if (plain.size > 200) plain.clear()
  plain.set(name, made)
  return made
}

function context_make(canvas: { width: number; height: number }) {
  const image = (width: number, height: number) => ({
    width, height, data: new Uint8ClampedArray(Math.max(4, Math.min(4e6, width * height * 4))),
  })
  const own: Record<string | symbol, unknown> = {
    canvas,
    measureText: (text: string) => ({
      width: text.length * 8, actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 4,
      fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4,
    }),
    getImageData: (_x: number, _y: number, width: number, height: number) => image(width, height),
    createImageData: image,
    createLinearGradient: () => ({ addColorStop: nothing }),
    createRadialGradient: () => ({ addColorStop: nothing }),
    createPattern: () => ({ setTransform: nothing }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getContextAttributes: () => ({}),
    isPointInPath: () => false,
  }
  return new Proxy(own, { get: (all, name) => name in all ? all[name] : nothing })
}

type Later = (run: () => void) => void

export function canvas_fill_in(
  window: PageWindow,
  blob: (bytes: Uint8Array, type: string) => Blob,
  later: Later,
): void {
  const contexts = new WeakMap<object, unknown>()
  const getContext = function (this: HTMLCanvasElement, kind: string) {
    if (kind !== '2d') return null
    if (!contexts.has(this)) contexts.set(this, context_make(this))
    return contexts.get(this)
  }
  // One for each page: Yink's page puts its own way of making a file in it
  // (src/client/hidden_frames.ts), and other pages would have that too.
  class HTMLCanvasElement extends window.HTMLCanvasElement {}
  Object.assign(window, { HTMLCanvasElement })
  Object.assign(HTMLCanvasElement.prototype, {
    getContext,
    // A canvas of no size has no picture.
    toBlob(this: Sized, done: (made: Blob | null) => void, type = 'image/png') {
      const bytes = picture_of(this)
      later(() => done(bytes === null ? null : blob(bytes, type)))
    },
    toDataURL(this: Sized) {
      const bytes = picture_of(this)
      return bytes === null ? 'data:,'
        : `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
    },
  })
  // As Safari's: there, with a two-dimensional context.
  const OffscreenCanvas = class OffscreenCanvas {
    constructor(public width: number, public height: number) {}
    getContext(kind: string) {
      return getContext.call(this as unknown as HTMLCanvasElement, kind)
    }
    convertToBlob = (asked?: { type?: string }) => new Promise<Blob>((done) =>
      later(() => done(blob(picture_of(this) ?? dot_bytes, asked?.type ?? 'image/png'))))
    transferToImageBitmap() {
      return { width: this.width, height: this.height, close: nothing }
    }
  }
  const Path2D = class Path2D {
    constructor() {
      return new Proxy(this, { get: () => nothing })
    }
  }
  const createImageBitmap = async () => ({ width: 1, height: 1, close: nothing })
  Object.assign(window, { OffscreenCanvas, Path2D, createImageBitmap })
}
