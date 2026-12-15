import { expect, test } from 'bun:test'
import { picture_png } from './canvas_pictures'
import { picture_draft } from './picture_attach'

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
