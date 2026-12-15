// Boards shaped like the ones a person keeps, made up from nothing of theirs: about 1,600
// shapes and 1.2 MB each, over several pages, of labelled cards, notes of a sentence or three,
// rules, arrows between cards and screenshots. The page a board opens on is its last, and
// carries the most. Every word and picture is generated from a seed, so each run is the same.

import { toRichText, type TLRecord } from '@tldraw/tlschema'
import { crc32, deflateSync } from 'node:zlib'
import { BoardPictures } from '../../src/server/board_pictures'
import { index_key } from '../../src/server/canvas_records'
import { scene_records } from '../../src/server/scene_records'
import type { Disk } from '../../src/server/storage'
import { picture_asset } from '../../src/shared/board_picture'
import type { SceneElement } from '../../src/shared/scene_types'

// Shapes on each page, last opened first, and how many of them are screenshots.
export const real_boards = [
  { name: 'atlas', pages: [240, 230, 160, 65, 76, 51, 260, 520], pictures: 72 },
  { name: 'ledger', pages: [320, 36, 195, 45, 1000], pictures: 16 },
] as const

// One part of scene_records at a time: it takes a bounded scene.
const part_elements = 400
const cell_w = 300
const cell_h = 210
const columns = 12
const first_picture_cell = 13

const words = (
  'plan field draft north river garden stone ledger market notes path frame review light ' +
  'water season harvest tally order sketch study margin corner signal bridge window measure ' +
  'reading guide table chapter thread budget county survey record pattern sample quarter ' +
  'meeting outline design layer detail border section column summary question answer'
).split(' ')

function random(seed: number) {
  let state = seed >>> 0 || 1
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state >>> 8) % max
  }
}

function sentence(next: (max: number) => number, count: number) {
  const said = Array.from({ length: count }, () => words[next(words.length)]!)
  said[0] = said[0]!.charAt(0).toUpperCase() + said[0]!.slice(1)
  return said.join(' ') + (next(4) === 0 ? ' ' + next(900) : '') + '.'
}

const common = { rotation: 0, opacity: 1, visible_when: [], on_tap: null, parent: null }

// The elements of one part, placed cell by cell from `first`, around the cells kept for
// pictures. Arrows join the card before them to the card after, both in this part.
function part(name: string, page: number, cells: readonly number[], seed: number) {
  const next = random(seed)
  const elements: SceneElement[] = []
  let card: string | null = null
  for (const n of cells) {
    const id = name + '-' + page + '-' + n
    const x = (n % columns) * cell_w + 40
    const y = Math.floor(n / columns) * cell_h + 40
    const roll = n === 0 ? 0 : next(100)
    if (roll < 42) {
      const text = Array.from({ length: 1 + next(4) }, () => sentence(next, 6 + next(14))).join(' ')
      elements.push({
        ...common,
        type: 'text',
        id,
        x,
        y,
        w: 260,
        text,
        color: 'black',
        size: 's',
        font: 'sans',
        align: 'start',
      })
    } else if (roll < 80 || card === null) {
      card = id
      elements.push({
        ...common,
        type: 'geo',
        id,
        x,
        y,
        w: 240,
        h: 140,
        geo: 'rectangle',
        text: sentence(next, 2 + next(5)),
        color: next(3) ? 'black' : 'blue',
        label_color: 'black',
        fill: next(2) ? 'none' : 'semi',
        dash: 'solid',
        size: 's',
        font: 'sans',
        align: 'middle',
        vertical_align: 'middle',
      })
    } else if (roll < 94) {
      const points = Array.from({ length: 2 + next(4) }, (_, i) => ({
        x: x + i * 60,
        y: y + next(80),
      }))
      elements.push({
        ...common,
        type: 'path',
        id,
        points,
        curved: next(2) === 0,
        color: 'grey',
        dash: 'solid',
        size: 's',
      })
    } else {
      const to = name + '-' + page + '-' + (n + 1) + '-card'
      elements.push(...connected_card(id, x, y, card, to, sentence(next, 2)))
    }
  }
  return elements
}

// A card and an arrow from the last card placed on the same page.
function connected_card(
  id: string, x: number, y: number, card: string, to: string, text: string,
): SceneElement[] {
  return [
    {
      ...common,
      type: 'geo',
      id: to,
      x: x + 20,
      y: y + 150,
      w: 200,
      h: 50,
      geo: 'rectangle',
      text,
      color: 'black',
      label_color: 'black',
      fill: 'none',
      dash: 'solid',
      size: 's',
      font: 'sans',
      align: 'middle',
      vertical_align: 'middle',
    },
    {
      ...common,
      type: 'arrow',
      id,
      text: '',
      color: 'black',
      label_color: 'black',
      dash: 'solid',
      size: 's',
      font: 'sans',
      route: 'arc',
      bend: 0,
      arrowhead_start: 'none',
      arrowhead_end: 'arrow',
      from: { kind: 'element', id: card, anchor: null },
      to: { kind: 'element', id: to, anchor: null },
    },
  ]
}

// A screenshot: flat panels and rows of words in grey, as a page of an app looks, and a
// photograph in one panel.
function picture_png(seed: number, width: number, height: number): Uint8Array {
  const next = random(seed)
  const rows = Buffer.alloc((width * 3 + 1) * height)
  const panels = Array.from({ length: 6 }, () => ({
    x: next(width),
    y: next(height),
    w: 80 + next(width / 2),
    h: 40 + next(height / 2),
    rgb: [next(256), next(256), next(256)],
  }))
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    const lettered = y % 18 < 9 && next(5) > 0
    for (let x = 0; x < width; x++) {
      const panel = panels.findLast(
        (one) => x >= one.x && x < one.x + one.w && y >= one.y && y < one.y + one.h,
      )
      const rgb = panel?.rgb ?? [246, 244, 238]
      const photo = panel === panels[0] ? next(48) : 0
      const ink = (lettered && x % 7 < 5 && next(3) === 0 ? 90 : 0) + photo
      rows[row + 1 + x * 3] = rgb[0]! - Math.min(rgb[0]!, ink)
      rows[row + 2 + x * 3] = rgb[1]! - Math.min(rgb[1]!, ink)
      rows[row + 3 + x * 3] = rgb[2]! - Math.min(rgb[2]!, ink)
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length)
    head.write(type, 4, 'latin1')
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])))
    return Buffer.concat([head, data, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// The board's records, with its pictures kept on its disk.
export function real_records(
  session: string,
  disk: Disk,
  spec: (typeof real_boards)[number],
  page_record: (page: number) => TLRecord,
): TLRecord[] {
  const pictures = BoardPictures.open(disk)
  const assets = Array.from({ length: spec.pictures }, (_, i) => {
    const kept = pictures.put(picture_png(i + 1, 1024, 768))
    if (typeof kept === 'string') throw new Error(kept)
    return picture_asset(session, kept)
  })
  const records: TLRecord[] = [...assets] as TLRecord[]
  const total = spec.pages.reduce((sum, n) => sum + n, 0)
  let pictured = 0
  for (const [page, count] of spec.pages.entries()) {
    const page_id = page_record(page)
    records.push(page_id)
    const share = Math.round((spec.pictures * count) / total)
    const shown = Math.min(share, spec.pictures - pictured, count - first_picture_cell)
    // Pictures among the rest, the first in view on a phone as the page opens.
    const every = Math.max(1, Math.floor((count - first_picture_cell) / Math.max(1, shown)))
    const pictured_cells = Array.from({ length: shown }, (_, i) => first_picture_cell + i * every)
    const cells = Array.from({ length: count }, (_, n) => n).filter(
      (n) => !pictured_cells.includes(n),
    )
    let n = 0
    for (let first = 0; first < cells.length; first += part_elements) {
      const seed = page * 1000 + first + 7
      const elements = part(spec.name, page, cells.slice(first, first + part_elements), seed)
      const places = elements.map((_, i) => n + i)
      n += elements.length
      for (const shape of scene_records(elements, places)) {
        const placed = shape.typeName === 'shape' && shape.parentId === 'page:page'
        records.push((placed ? { ...shape, parentId: page_id.id } : shape) as TLRecord)
      }
    }
    for (const at of pictured_cells) {
      const asset = assets[pictured++]!
      records.push({
        typeName: 'shape',
        type: 'image',
        id: 'shape:' + spec.name + '-picture-' + pictured,
        index: index_key(n++),
        parentId: page_id.id,
        x: (at % columns) * cell_w + 40,
        y: Math.floor(at / columns) * cell_h + 40,
        rotation: 0,
        isLocked: false,
        opacity: 1,
        meta: {},
        props: {
          assetId: asset.id,
          w: 260,
          h: 195,
          url: '',
          altText: '',
          playing: true,
          crop: null,
          flipX: false,
          flipY: false,
        },
      } as unknown as TLRecord)
    }
  }
  return records
}
