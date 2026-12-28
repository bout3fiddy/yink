import { expect, test } from 'bun:test'
import { crop_dimensions_valid } from '../shared/chat_crop'
import { gif_length, gif_sheet, moments_seen } from '../shared/gif_sheet'
import { pixels_plain } from '../shared/gif'
import { gif_columns, gifs_read } from './gif_search'

test('the frames of any GIF are laid in order, apart, within what a message carries', () => {
  const sizes = [[1, 1], [16, 16], [480, 270], [270, 480], [2000, 2000], [4000, 60], [60, 4000]]

  for (const [width, height] of sizes as [number, number][]) {
    for (let count = 2; count <= 9; count++) {
      for (const shrink of [1, 0.4, 0.05]) {
        const { cells, ...sheet } = gif_sheet(width, height, count, 480, shrink)
        expect(crop_dimensions_valid(sheet.width, sheet.height)).toBe(true)
        expect(cells).toHaveLength(count)

        for (const [index, cell] of cells.entries()) {
          expect(cell.x + cell.width).toBeLessThanOrEqual(sheet.width)
          expect(cell.y + cell.height).toBeLessThanOrEqual(sheet.height)
          const next = cells[index + 1]
          if (!next) continue

          const beside = next.y === cell.y && next.x >= cell.x + cell.width
          expect(beside || next.y > cell.y + cell.height).toBe(true)
        }
      }
    }
  }
})

test('the moments looked at are spread out, the first among them', () => {
  expect([1, 3, 4, 9].map(moments_seen)).toEqual([[0], [0, 1, 2], [0, 1, 2, 3], [0, 2, 4, 6]])
})

test('fewer shades keep black, white and full colours, and what is clear is white', () => {
  const pixels = Uint8ClampedArray.of(0, 255, 130, 255, 9, 9, 9, 0)
  expect([...pixels_plain(pixels)]).toEqual([0, 255, 132, 255, 255, 255, 255, 255])
})

test('a length is said shortly', () => {
  expect([0.04, 1.24, 9.96, 12.4].map(gif_length)).toEqual(['0.1 s', '1.2 s', '10 s', '12 s'])
})

test('what was found stands in two columns of about one height', () => {
  const gif = (id: string, height: number) => ({ id, width: 200, height, title: id })
  const [left, right] = gif_columns([gif('a', 400), gif('b', 100), gif('c', 100), gif('d', 300)])
  expect([left, right].map((column) => column.map(({ id }) => id))).toEqual([
    ['a'],
    ['b', 'c', 'd'],
  ])
})

test('an answer that is not what was asked for reads as none', () => {
  const good = { id: 'a1', width: 200, height: 100, title: 'Cat' }
  expect(gifs_read({ found: [good] })).toEqual([good])

  for (const bad of [{ ...good, id: '../a' }, { ...good, width: 0 }, { ...good, title: 1 }, null]) {
    expect(gifs_read({ found: [bad] })).toBeNull()
  }

  expect(gifs_read({})).toBeNull()
})

let gif_mark = 0

function gif_test_canvas() {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: '', font: '', textBaseline: '', imageSmoothingQuality: '', fillRect() {},
      fillText() {}, putImageData() {}, drawImage() {},
    }),
    toBlob(done: (blob: Blob | null) => void, type?: string) {
      const b = new Uint8Array(58)
      b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const v = new DataView(b.buffer)
      const t = new TextEncoder()
      const put = (at: number, n: number, k: string) => {
        v.setUint32(at, n)
        b.set(t.encode(k), at + 4)
      }
      put(8, 13, 'IHDR')
      v.setUint32(16, canvas.width)
      v.setUint32(20, canvas.height)
      b.set([8, 6], 24)
      put(33, 1, 'IDAT')
      b[41] = ++gif_mark & 255
      put(46, 0, 'IEND')
      done(new Blob([b as unknown as BlobPart], { type: type ?? 'image/png' }))
    },
  }
  return canvas
}

test('GIFs chosen on one board do not evict another board’s held GIF', async () => {
  const { gif_made } = await import('../shared/gif_fixture')
  const doc = {
    documentElement: { dataset: {} as Record<string, string> },
    createElement: (tag: string) => tag === 'canvas' ? gif_test_canvas() : new EventTarget(),
  }
  const values: Record<string, unknown> = {
    document: doc,
    ImageData: function (..._: unknown[]) {},
    Image: function () {
      return {
        naturalWidth: 10, naturalHeight: 10,
        onload: null as (() => void) | null,
        removeAttribute() {},
        set src(_: string) { queueMicrotask(() => this.onload?.()) },
      }
    },
    createImageBitmap: async () => ({ close() {} }),
    fetch: async () => new Response('{}', { status: 200 }),
  }
  const prior = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  try {
    const module = await import(`./gif_held.ts?${gif_mark}`) as typeof import('./gif_held')
    const add = async (session: string, fill: number) => {
      const bytes = gif_made(2, 2, [{ ms: 100, fill }, { ms: 100, fill: 2 }])
      const file = new Blob([bytes as unknown as BlobPart], { type: 'image/gif' })
      const picture = await module.gif_draft(file, session)
      expect(picture).not.toBeNull()
      return picture!
    }
    const a = await add('aaaaaaaaaaaaaaaa', 1)
    for (let i = 0; i < 20; i++) await add('bbbbbbbbbbbbbbbb', 2)
    expect(module.gif_shown(a)).not.toBeNull()
    expect('held' in (await module.picture_named(a))).toBe(true)
    for (let i = 0; i < 20; i++) await add('aaaaaaaaaaaaaaaa', 3)
    expect(module.gif_shown(a)).toBeNull()
  } finally {
    for (const key of Object.keys(values)) {
      const found = prior[key]
      if (found) Object.defineProperty(globalThis, key, found)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
