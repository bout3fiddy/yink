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
