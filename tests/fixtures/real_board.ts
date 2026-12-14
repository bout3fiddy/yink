// A board shaped like the person's own large boards, made up from nothing of theirs: the same
// numbers of pages, shapes of each kind and lengths of text, so the same size (about 1.2 MB as
// the board sends it) and the same ratio deflated (about seven to one). The words are drawn
// from a small list by a fixed seed, so every run gets the same board.
import { createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID } from '@tldraw/tlschema'
import type { TLPage, TLRecord } from '@tldraw/tlschema'
import { index_key } from '../../src/server/canvas_records'
import { scene_records } from '../../src/server/scene_records'
import type { SceneElement } from '../../src/shared/scene_types'

// Shapes on each page, oldest first. The newest, which a device opens, is a middling one.
const page_shapes = [680, 380, 260, 210, 140, 90, 60, 45, 25, 250]

const words = (
  'the a of to and in that it is was for on are as with be at by this from or have an they ' +
  'which one you were her all she there would their we him been has when who will more no if ' +
  'out so said what up its about into than them can only other new some could time these two ' +
  'may then do first any my now such like our over man me even most made after also did many ' +
  'before must through back years where much your way well down should because each just those ' +
  'people how too little state good very make world still own see men work long get here ' +
  'between both life being under never day same another know while last might us great old ' +
  'year off come since against go came right used take three plan board page draw agent phone ' +
  'sketch layer frame review launch idea user flow screen notes design build test ship release ' +
  'model price market team goal week cost risk scope vision product search sync camera voice'
).split(' ')

// A small fixed generator: the same seed gives the same board.
function random_from(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Random = () => number

function sentence(random: Random, count: number): string {
  const said: string[] = []
  for (let i = 0; i < count; i++) {
    // Common words far more often than rare ones, as in writing.
    said.push(words[Math.floor(words.length * random() ** 2.2)]!)
  }
  const text = said.join(' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// Most labels are a few words; one in eight is a paragraph.
function label(random: Random): string {
  if (random() < 0.125) return sentence(random, 30 + Math.floor(random() * 70)) + '.'
  return sentence(random, 2 + Math.floor(random() * 12))
}

const common = { rotation: 0, opacity: 1, visible_when: [], on_tap: null, parent: null } as const

const id_letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

// As tldraw names a shape: twenty-one letters by chance.
function id_random(random: Random): string {
  return Array.from({ length: 21 }, () => id_letters[Math.floor(random() * 62)]).join('')
}

// Where a person drops a shape: on the grid, or anywhere to the full precision of a pointer.
const at = (random: Random, cell: number) =>
  random() < 0.5 ? cell + Math.round(random() * 4) * 10 : cell + random() * 40

function element(name: string, random: Random, p: number, i: number): SceneElement {
  const id = i === 0 ? name + '-' + p + '-0' : id_random(random)
  const x = at(random, (i % 12) * 260)
  const y = at(random, Math.floor(i / 12) * 180)
  const roll = i === 0 ? 0 : random()

  if (roll < 0.45) {
    const text = i === 0 ? 'Field notes ' + p : label(random)
    return {
      ...common,
      type: 'text',
      id,
      x,
      y,
      w: 215,
      text,
      color: 'black',
      size: 'm',
      font: 'sans',
      align: 'start',
    }
  }

  if (roll < 0.75) {
    return {
      ...common,
      type: 'geo',
      id,
      geo: 'rectangle',
      x,
      y,
      w: 200,
      h: 120,
      text: sentence(random, 1 + Math.floor(random() * 8)),
      color: 'blue',
      label_color: 'black',
      fill: 'semi',
      dash: 'solid',
      size: 's',
      font: 'sans',
      align: 'middle',
      vertical_align: 'middle',
    }
  }

  const points = Array.from({ length: 2 + Math.floor(random() * 4) }, (_, n) => ({
    x: at(random, x + n * 37),
    y: at(random, y + 30),
  }))
  return {
    ...common,
    type: 'path',
    id,
    points,
    curved: false,
    color: 'grey',
    dash: 'solid',
    size: 's',
  }
}

// Arrows join some of the boxes on a page, as diagrams do.
function arrows(name: string, random: Random, p: number, placed: SceneElement[]) {
  const boxes = placed.filter((shape) => shape.type === 'geo')
  const made: SceneElement[] = []
  for (let a = 0; a + 1 < boxes.length && made.length < boxes.length / 6; a += 6) {
    made.push({
      ...common,
      type: 'arrow',
      id: id_random(random),
      from: { kind: 'element', id: boxes[a]!.id, anchor: null },
      to: { kind: 'element', id: boxes[a + 1]!.id, anchor: null },
      text: random() < 0.3 ? sentence(random, 2) : '',
      color: 'black',
      label_color: 'black',
      dash: 'solid',
      size: 's',
      font: 'sans',
      route: 'arc',
      bend: 0,
      arrowhead_start: 'none',
      arrowhead_end: 'arrow',
    })
  }
  return made
}

export const real_pages = page_shapes.length

// The board's records, as a board keeps them. Shape 0 of the newest page is a text reading
// `Field notes <page>`, which a test looks for once the board is drawn.
export function real_board_records(name: string): TLRecord[] {
  const random = random_from(1_201_000)
  const records: TLRecord[] = [DocumentRecordType.create({ id: TLDOCUMENT_ID })]
  for (const [p, count] of page_shapes.entries()) {
    const id = PageRecordType.createId(p === 0 ? 'page' : String(p))
    records.push(
      PageRecordType.create({
        id,
        name: 'Page ' + (p + 1),
        index: index_key(p) as TLPage['index'],
      }),
    )
    const placed = Array.from({ length: count }, (_, i) => element(name, random, p, i))
    const shapes = scene_records([...placed, ...arrows(name, random, p, placed)])
    for (const shape of shapes) {
      records.push(shape.typeName === 'shape' ? ({ ...shape, parentId: id } as TLRecord) : shape)
    }
  }
  return records
}

// The board as its file holds it.
export function real_board_payload(name: string): string {
  return JSON.stringify({
    clock: 1,
    schema: createTLSchema().serialize(),
    documents: real_board_records(name).map((state) => ({ state, lastChangedClock: 1 })),
  })
}
