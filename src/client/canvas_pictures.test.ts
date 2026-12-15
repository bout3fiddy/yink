import { expect, test } from 'bun:test'
import { picture_png } from './canvas_pictures'
import { picture_draft, picture_resizer } from './picture_attach'

for (const path of ['canvas', 'chat']) {
  test(path + ' refuses an overlarge source before asking for a full decode', async () => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'Image')
    let decodes = 0
    class Header {
      naturalWidth = 10000
      naturalHeight = 6000
      onload?: () => void
      set src(_url: string) { queueMicrotask(() => this.onload?.()) }
      removeAttribute() {}
      async decode() {
        decodes++
        throw Error('full raster')
      }
    }
    Object.defineProperty(globalThis, 'Image', { configurable: true, value: Header })
    try {
      const file = new Blob(['small file'], { type: 'image/png' })
      const call = path === 'canvas' ? picture_png(file) : picture_draft(file, 'default')
      await expect(call).rejects.toThrow('too large to read')
      expect(decodes).toBe(0)
    } finally {
      if (prior) Object.defineProperty(globalThis, 'Image', prior)
      else Reflect.deleteProperty(globalThis, 'Image')
    }
  })
}

test('smaller encodes stay on the native path after the first fallback for this file', async () => {
  let workers = 0
  let native = 0
  const blob = new Blob()
  const paint = async () => {
    native++
    return blob
  }
  const encoder = {
    picture: async () => (++workers === 1 ? null : blob),
    blob: async () => null,
  }
  const resize = picture_resizer(blob, paint, encoder)
  for (const width of [400, 200, 100]) await resize({ width, height: width })
  expect(workers).toBe(1)
  expect(native).toBe(3)
  // The next file can still use the worker, even in the same visit.
  await picture_resizer(blob, paint, encoder)({ width: 100, height: 100 })
  expect(workers).toBe(2)
  expect(native).toBe(3)
})
