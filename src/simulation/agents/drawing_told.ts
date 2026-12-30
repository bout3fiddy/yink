import { record_hash, type SceneRecord } from '../../server/native_room_view'
import type { RecordLike } from '../pen/ledger'
import { settled, waited } from '../world/run'
import { pen_open, pens_of } from '../steps/requests/drawing'
import { is_unseen } from '../world/classes'
import type { World } from '../world/world'
import type { Json } from './commands'

export type Drawing = ReadonlyMap<string, RecordLike>
type Box = { x: number; y: number; w: number; h: number }
type Wrong = (what: string) => void

const step_ms_max = 10_000
const words_sure = 100
const words_max = 40
const name_sure = 50
const found_max = 40
const drawn = new Set(['page', 'shape', 'binding'])

export async function drawing_now(world: World, board: string): Promise<Drawing | null> {
  const pens = pens_of(world)
  const open = pens.there().find((pen) =>
    pen.board === board && pen.guest === null && pen.settled)
  const pen = open ?? await pen_open(world, world.stage, board)
  if (pen === null) return null
  await waited(world, () => pen.settled || !pen.there, step_ms_max)
  for (const wait_ms of [0, 20, 200, 2000]) {
    await settled(world, wait_ms)
    if (!pen.settled || pen.hash() !== await drawing_mark(world, board)) continue
    const records = pen.records()
    if (pen !== open) pens.close(pen, true)
    return records
  }
  if (pen !== open) pens.close(pen, true)
  return null
}

export async function drawing_mark(world: World, board: string): Promise<unknown> {
  return (await world.stage.ask(`/api/status?session=${board}`)).json?.document_hash
}

const of_guest = ({ meta }: RecordLike): boolean =>
  (meta as { guest?: unknown } | undefined)?.guest !== undefined

const squashed = (text: string) => text.replace(/[\s/]+/g, ' ').trim()
const name_seen = (name: unknown): string =>
  squashed([...String(name)].filter((one) => !is_unseen(one)).join('')).slice(0, name_sure).trim()
const name_of = ({ id, name }: RecordLike): string => name_seen(name) || name_seen(id)

function plainly(record: RecordLike): unknown {
  const { props, ...rest } = record as RecordLike & { props?: Json }
  if (record.typeName === 'page') return { ...rest, name: name_of(record) }
  if (props === undefined) return rest
  const { segments, ...others } = props
  return { ...rest, props: others }
}

export function text_of(record: RecordLike): string {
  const { richText, text, name } = (record.props ?? {}) as Json
  const inside = (node: Json | null): string => typeof node?.text === 'string' ? node.text
    : !Array.isArray(node?.content) ? ''
      : (node.content as Json[]).map(inside).join(node.type === 'paragraph' ? '' : ' ')
  const own = richText ? inside(richText as Json) : ''
  const said = own || (typeof text === 'string' ? text : '') ||
    (record.type === 'frame' && typeof name === 'string' ? name : '')
  return squashed(said)
}

function page_of(drawing: Drawing, record: RecordLike): string | null {
  let at: RecordLike | undefined = record
  for (let depth = 0; depth < 100 && at?.typeName === 'shape'; depth += 1) {
    at = drawing.get(at.parentId as string)
  }
  return at?.typeName === 'page' ? at.id : null
}

function box_of(record: RecordLike): Box | null {
  const { type, parentId, rotation, x, y, props } = record as RecordLike & {
    x: number; y: number; props: Json
  }
  const plain = type === 'geo' && !props.growY && (props.scale ?? 1) === 1 && !rotation &&
    String(parentId).startsWith('page:')
  return plain ? { x, y, w: props.w as number, h: props.h as number } : null
}

const area_read = (area: string): Box => {
  const [x, y, w, h] = area.split(',').map(Number)
  return { x: x!, y: y!, w: w!, h: h! }
}
const inside = (one: Box, other: Box, spare: number): boolean =>
  one.x >= other.x - spare && one.y >= other.y - spare &&
  one.x + one.w <= other.x + other.w + spare && one.y + one.h <= other.y + other.h + spare
const touches = (one: Box, other: Box, spare: number): boolean =>
  one.x < other.x + other.w + spare && other.x < one.x + one.w + spare &&
  one.y < other.y + other.h + spare && other.y < one.y + one.h + spare

export function scene_look(
  drawing: Drawing, scene: Json, asked: { area?: string; page?: string }, wrong: Wrong,
): void {
  const told = new Map((scene.records as RecordLike[]).map((record) => [record.id, record]))
  for (const [id, record] of told) {
    const held = drawing.get(id)
    if (held === undefined) wrong(`${id} is not on the board`)
    else if (of_guest(held)) wrong(`${id} was drawn by a guest`)
    else if (!Bun.deepEquals(plainly(record), plainly(held))) {
      wrong(`${id} is ${JSON.stringify(plainly(held))}\ntold ${JSON.stringify(plainly(record))}`)
    }
  }
  const area = asked.area === undefined ? null : area_read(asked.area)
  for (const record of drawing.values()) {
    if (!drawn.has(record.typeName) || of_guest(record)) continue
    const there = told.has(record.id)
    if (area === null) {
      if (!there) wrong(`${record.id} is left out`)
      continue
    }
    const box = record.typeName === 'shape' ? box_of(record) : null
    if (box === null) continue
    const near = record.parentId === asked.page && touches(box, area, 1)
    if (near && touches(box, area, -1) && !there) wrong(`${record.id} in the area is left out`)
    if (!near && there && ![...told.values()].some(({ parentId }) => parentId === record.id)) {
      wrong(`${record.id} is not in the area`)
    }
  }
}

type PageTold = {
  page: string; name: string; shapes: number
  regions: { area: string; shapes: number; words: string[] }[]
}

export function map_look(world: World, drawing: Drawing, map: Json, wrong: Wrong): void {
  const pages = [...drawing.values()].filter(({ typeName }) => typeName === 'page')
  for (const told of map.pages as PageTold[]) {
    const page = pages.find(({ id }) => id === told.page)
    if (page === undefined || name_of(page) !== name_seen(told.name)) {
      wrong(`no page ${told.page} ${told.name}`)
    }
    const mine = [...drawing.values()].filter((record) => record.typeName === 'shape' &&
      !of_guest(record) && page_of(drawing, record) === told.page)
    const count = mine.filter(({ type }) => type !== 'group').length
    const sum = told.regions.reduce((all, { shapes }) => all + shapes, 0)
    if (told.shapes !== count || sum !== count) {
      wrong(`${told.page} has ${count} shapes, told ${told.shapes}, in regions ${sum}`)
    }
    const words = told.regions.flatMap((region) => region.words)
    const all = JSON.stringify(mine)
    for (const { word } of world.marks.in(words.join('\n'))) {
      if (!all.includes(word)) wrong(`${word} is not on ${told.page}`)
    }
    const areas = told.regions.map(({ area }) => area_read(area))
    const cut = told.regions.some((region) => region.words.length >= words_max)
    for (const record of mine) {
      const text = text_of(record).slice(0, words_sure)
      if (!cut && text !== '' && !words.some((one) => squashed(one).startsWith(text))) {
        wrong(`${record.id} says ${JSON.stringify(text)}, which is left out of ${
          JSON.stringify(words)}`)
      }
      const box = box_of(record)
      if (box !== null && !areas.some((area) => inside(box, area, 1))) {
        wrong(`${record.id} at ${JSON.stringify(box)} is in no region`)
      }
    }
  }
}

export function found_look(
  drawing: Drawing, map: Json, { find, only }: { find: string; only: string | undefined },
  wrong: Wrong,
): void {
  const asked = find.toLowerCase().split(/[\s/]+/).filter((word) => word !== '')
  if (asked.length === 0 || asked.some((word) => word.endsWith('…'))) return
  const found = map.found as { page: string; id: string; area: string }[]
  const holds = (text: string) => asked.every((word) => text.toLowerCase().includes(word))
  for (const { id, page, area } of found) {
    const held = drawing.get(id)
    if (held === undefined || of_guest(held)) wrong(`${id} is not there to be found`)
    else if (text_of(held) !== '' && !holds(text_of(held))) {
      wrong(`${id} says ${JSON.stringify(text_of(held))}`)
    } else if (page_of(drawing, held) !== page || page !== (only ?? page)) {
      wrong(`${id} is not on ${only ?? page}`)
    } else {
      const box = box_of(held)
      if (box !== null && !inside(box, area_read(area), 1)) wrong(`${id} is not at ${area}`)
    }
  }
  if (found.length >= found_max || /(^|\s)\/(\s|$)/.test(find)) return
  for (const record of drawing.values()) {
    if (record.typeName !== 'shape' || of_guest(record) || record.type === 'group') continue
    const page = page_of(drawing, record)
    if (page === null || page !== (only ?? page)) continue
    if (found.some(({ id }) => id === record.id)) continue
    if (holds(text_of(record).slice(0, words_sure))) wrong(`${record.id} is not found`)
  }
}

export function shown_look(drawing: Drawing, file: string, told: Json, wrong: Wrong): void {
  const shape = drawing.get(told.shape as string)
  if (shape === undefined) return wrong(`${told.shape} is not on the board`)
  const lines = file.split('\n').slice((told.first as number) - 1, told.last as number)
  const text = squashed(JSON.stringify(shape.props))
  const missed = lines.find((line) => !text.includes(squashed(JSON.stringify(line).slice(1, -1))))
  if (missed !== undefined) wrong(`${told.shape} lacks the line ${JSON.stringify(missed)}`)
}

const own = new Set(['id', 'index', 'typeName', 'text', 'start', 'end', 'segments', 'base_hash'])

function given_look(sent: Json, held: RecordLike | undefined, id: string, wrong: Wrong): void {
  if (held === undefined) return wrong(`${id} was put there and is not`)
  const { props = {}, ...rest } = sent
  for (const [from, to] of [[rest, held], [props as Json, (held.props ?? {}) as Json]]) {
    for (const [name, value] of Object.entries(from!)) {
      if (own.has(name) || JSON.stringify(value).includes(':new-')) continue
      const now = (to as Json)[name]
      if (!Bun.deepEquals(now, value)) {
        wrong(`${id} ${name}: sent ${JSON.stringify(value)}, is ${JSON.stringify(now)}`)
      }
    }
  }
}

export function edit_look(drawing: Drawing, edit: Json, told: Json, wrong: Wrong): void {
  if (told.result !== 'written') return
  const since = (held: RecordLike | undefined): boolean => held !== undefined &&
    (told.hashes as Json)?.[held.id] !== record_hash(held as SceneRecord)
  const ids = new Map((told.minted as { placeholder: string; id: string }[])
    .map(({ placeholder, id }) => [placeholder, id]))
  for (const add of (edit.adds ?? []) as Json[]) {
    const id = ids.get(add.id as string)
    if (id === undefined) wrong(`${add.id} was given no name`)
    else if (!since(drawing.get(id))) given_look(add, drawing.get(id), id, wrong)
  }
  for (const { record } of (edit.updates ?? []) as { record: Json }[]) {
    const held = drawing.get(record.id as string)
    if (!since(held)) given_look(record, held, record.id as string, wrong)
  }
  for (const { id } of (edit.deletes ?? []) as { id: string }[]) {
    if (drawing.has(id)) wrong(`${id} was taken away and is there`)
  }
}
