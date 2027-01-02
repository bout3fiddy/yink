import { page_id_pattern } from '../shared/take'
import type { Binding } from '../shared/whiteboard'
import { page_items, shape_words, type SceneRecord } from './board_context'
import {
  area_text, box_rounded, boxes_touch, map_found_max, regions_of, type Region,
} from './board_map'
import type { Options } from './commands'
import { scene_fetch, type SceneRead } from './native_commands'
import { failure, success, type Outcome } from './output'
import { board_port } from './session_commands'

const region_words_max = 40
const find_chars_max = 200
const map_help = 'yink whiteboard-map --help'

const usage = (message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: map_help })

const scene_usage = (message: string) =>
  failure('usage_error', message, {
    action: 'fix_usage', command: 'yink whiteboard-scene --help',
  })

const scene_area_chars_max = 128
const scene_area_number = /^\s*-?\d+(\.\d+)?\s*$/u

function scene_area_parse(flag: string) {
  const parts = flag.length <= scene_area_chars_max ? flag.split(',') : []
  const numbers = parts.map((part) => (scene_area_number.test(part) ? Number(part) : NaN))
  const [x, y, w, h] = numbers

  if (numbers.length !== 4 || !numbers.every(Number.isFinite)) return null
  return w! > 0 && h! > 0 ? { x: x!, y: y!, w: w!, h: h! } : null
}

export function scene_part(whole: SceneRead, area_flag: string, page_flag?: string) {
  const area = scene_area_parse(area_flag)
  const pages = whole.records.filter((record) => record.typeName === 'page')
  const page = page_flag === undefined && pages.length === 1 ? pages[0]!.id : page_flag

  if (area === null) return scene_usage('Give --area=<x,y,w,h> in page units, w and h above 0.')

  if (page === undefined || !pages.some((record) => record.id === page)) {
    return scene_usage('Give --page <page:id> with --area: a page of this board, from its brief.')
  }

  const by_id = new Map(whole.records.map((record) => [record.id, record]))
  const kept = new Set<string>([page])

  for (const { id } of page_items(whole.records, page, by_id).filter((item) =>
    boxes_touch(item.box, area),
  )) {
    let at = by_id.get(id)

    for (let depth = 0; depth < 64 && at?.typeName === 'shape'; depth++) {
      kept.add(at.id)
      at = by_id.get(at.parentId ?? '')
    }
  }

  const records = whole.records.filter((record) => {
    const ends = record as { fromId?: string; toId?: string }
    return record.typeName === 'binding'
      ? kept.has(ends.fromId ?? '') && kept.has(ends.toId ?? '')
      : kept.has(record.id)
  })
  const hashes = Object.fromEntries(
    records.flatMap(({ id }) => (id in whole.hashes ? [[id, whole.hashes[id]!]] : [])),
  )
  return { ...whole, records, hashes }
}

export type PageMap = {
  page: string
  name: string
  shapes: number
  regions: { area: string; shapes: number; words: string[] }[]
}
export type Found = { page: string; id: string; area: string; region: string; words: string }

export async function map_command(binding: Binding, options: Options): Promise<Outcome> {
  const { page, find } = options

  if (page !== undefined && !page_id_pattern.test(page)) return usage('Give --page <page:id>.')

  if (find !== undefined && (find.trim() === '' || [...find].length > find_chars_max)) {
    return usage(`Give --find some words, at most ${find_chars_max} characters.`)
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const scene = await scene_fetch(port, binding)

  if ('kind' in scene) return scene

  const pages = scene.records.filter(
    (record) => record.typeName === 'page' && (page === undefined || record.id === page),
  )

  if (pages.length === 0) return usage('Give --page a page of this board, as its brief names.')

  const { session, base_sequence } = scene

  if (find !== undefined) {
    const found = map_find(scene.records, pages, find)
    const lines = found.map((one) => `${one.page} ${one.area} ${one.id}: ${one.words}`)
    const human = lines.length > 0 ? lines.join('\n') : 'No shape holds those words.'
    return success('map_found', human, String(found.length), { session, base_sequence, found })
  }

  const maps = pages.map((record) => page_map(scene.records, record))
  const human = maps.map(map_text).join('\n\n')
  return success('map_read', human, String(maps.length), { session, base_sequence, pages: maps })
}

export function page_map(records: readonly SceneRecord[], page: SceneRecord): PageMap {
  const items = page_items(records, page.id)
  const regions = regions_of(items).map((region) => {
    const kept = region.words.slice(0, region_words_max)
    const more = region.words.length - kept.length
    return {
      area: area_text(region.box),
      shapes: region.ids.length,
      words: more > 0 ? [...kept, `… ${more} more`] : kept,
    }
  })
  return { page: page.id, name: page.name ?? page.id, shapes: items.length, regions }
}

function map_text(map: PageMap): string {
  const lines = map.regions.map(
    (region) => `- ${region.area} (${region.shapes}): ${region.words.join(' · ')}`,
  )
  return [`Page "${map.name}" (${map.page}): ${map.shapes} shapes`, ...lines].join('\n')
}

export function map_find(
  records: readonly SceneRecord[],
  pages: readonly SceneRecord[],
  find: string,
): Found[] {
  const given = find.toLowerCase().split(/\s+/u).filter((word) => word !== '')
  const trimmed = given.map((word) => word.replace(/…$/u, '')).filter((word) => word !== '')
  const asked = trimmed.length > 0 ? trimmed : given
  const found: Found[] = []
  const by_id = new Map(records.map((record) => [record.id, record]))

  for (const page of pages) {
    const items = page_items(records, page.id, by_id)
    const hits = items.filter((item) => {
      const shape = by_id.get(item.id)
      const whole = shape?.typeName === 'shape' ? shape_words(shape, null) : item.words
      if (whole === null) return false
      const words = whole.toLowerCase()
      return asked.every((word) => words.includes(word))
    })
    const regions: Region[] = hits.length > 0 ? regions_of(items) : []

    for (const hit of hits.slice(0, map_found_max - found.length)) {
      const region = regions.find(({ ids }) => ids.includes(hit.id))
      const around = region ?? regions.find(({ box }) => boxes_touch(box, hit.box))
      found.push({
        page: page.id,
        id: hit.id,
        area: area_text(box_rounded(hit.box)),
        region: area_text(around?.box ?? box_rounded(hit.box)),
        words: hit.words!,
      })
    }
  }

  return found
}
