// A drawing page that asks for it is sent a board's opening message in parts: its whole front
// page, or what its view at rest shows first, then the rest in batches the page takes in
// behind what it has drawn (`src/client/staged_socket.ts`). A page that did
// not ask, and every later connection of one that did, is sent the message whole.
//
// A part never holds half of anything a person can act on. Shapes are kept together with the
// whole of every group they are in or hold, and with every arrow bound to them and what
// those arrows are bound to: a set tied in these ways is sent in one part. So whatever the
// page holds, erasing or moving it touches nothing the page has yet to receive. The first
// part also carries the topmost and bottommost shape of every page, so a stroke drawn
// before the rest arrives is stacked above everything, and every arrow that is bound: an
// arrow is re-stacked over what it points at when it arrives on a board already drawn, and
// one that arrives with the opening is left where its author put it.
//
// The first part says how many batches follow, and they follow it at once: nothing else the
// board says can come between them, so the page always knows whether it holds everything.

import { assert } from '../shared/assert'
import { page_opening, pages_listed } from '../client/board_pages'
import { view_state_rest } from '../shared/scene_controls'
import { shape_view_read, shape_view_shown, views_controls_read } from '../client/native_views'

// One entry of a sync diff: `['put', record]`, `['patch', changes]` or `['remove']`.
export type DiffOp = readonly unknown[]
export type OpenDiff = Readonly<Record<string, DiffOp>>
export type OpeningSplit = {
  readonly front?: string
  readonly first: OpenDiff
  readonly rest: readonly OpenDiff[]
}

// Records to a batch: a frame's worth of work on an iPad. A batch is only cut between sets
// that do not need one another, so one may run over.
export const batch_records = 96

const document_id = 'document:document'

// How the sync room's own opening message begins, as it serializes it.
const opening_prefix = '{"type":"connect"'

type Read = {
  readonly front?: string
  // Each shape or binding, with the member of its set that stands for the set.
  readonly lead: Map<string, string>
  readonly loose: string[]
  readonly wanted: string[]
}

const field = (record: object, name: string): string => {
  assert(record !== null && typeof record === 'object', 'a record is an object')
  assert(name.length > 0, 'a field has a name')
  const value = (record as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : ''
}

// The member standing for the set `id` is in. Paths are shortened as they are walked.
function lead_of(lead: Map<string, string>, id: string): string {
  let at = id
  assert(lead.has(id), 'only a member of the drawing has a set')

  while (lead.get(at) !== at) at = lead.get(at)!

  for (let walk = id; walk !== at;) {
    const next = lead.get(walk)!
    lead.set(walk, at)
    walk = next
  }

  assert(lead.get(id) === at, 'a walked path is shortened to its end')
  return at
}

// Ties two records into one set. A name that is no record of this drawing ties nothing.
function tie(lead: Map<string, string>, a: string, b: string): void {
  if (!lead.has(a) || !lead.has(b)) return

  lead.set(lead_of(lead, a), lead_of(lead, b))
  assert(lead_of(lead, a) === lead_of(lead, b), 'tied records share a set')
}

type Shape = { readonly id: string; readonly parent: string; readonly index: string }

// The topmost and bottommost child of every page: new work is stacked against these. A group
// comes whole, so its own ends come with it.
function edges(shapes: readonly Shape[]): string[] {
  const top = new Map<string, Shape>()
  const bottom = new Map<string, Shape>()

  for (const shape of shapes) {
    const high = top.get(shape.parent)
    const low = bottom.get(shape.parent)

    if (high === undefined || shape.index > high.index) top.set(shape.parent, shape)

    if (low === undefined || shape.index < low.index) bottom.set(shape.parent, shape)
  }

  assert(top.size === bottom.size, 'every parent has a top and a bottom')
  assert(top.size <= shapes.length, 'a parent is counted only for a shape it holds')
  return [...top.values(), ...bottom.values()].map((shape) => shape.id)
}

// Use the very order the page picker uses, including ties and a kept page since deleted.
// Only pages that know how to wait for the other pages send a preference.
function front_page(diff: OpenDiff, kept: string | undefined): string | undefined {
  if (!kept) return

  const pages = []
  for (const [id, op] of Object.entries(diff)) {
    const record = op[1]
    if (!record || typeof record !== 'object' || field(record, 'typeName') !== 'page') continue
    pages.push({ id, index: field(record, 'index') })
  }
  if (pages.length < 2) return

  const front = page_opening(pages_listed(pages, null), kept)
  assert(diff[front] !== undefined, 'the front page is in the opening')
  return front
}

// A view at rest or a complete front page. No partial records or reconnects.
function opening_read(diff: OpenDiff, kept?: string): Read | null {
  const document = diff[document_id]?.[1]
  const meta = document && typeof document === 'object' ? (document as { meta?: unknown }).meta : 0
  const controls = views_controls_read(meta)
  const front = controls === null ? front_page(diff, kept) : undefined

  if (controls === null && !front) return null

  const effect = controls && { controls, state: view_state_rest(controls) }
  const read: Read = { lead: new Map(), loose: [], wanted: [], ...(front && { front }) }
  const shapes: Shape[] = []
  const ties: [string, string][] = []

  for (const [id, op] of Object.entries(diff)) {
    const record = op[1]

    if (op[0] !== 'put' || record === null || typeof record !== 'object') return null

    const type = field(record, 'typeName')

    if (type === 'shape') {
      // A script can read or edit targets anywhere in the document as soon as it
      // starts. No page of such a drawing is independent of the other pages.
      const meta = (record as { meta?: { script?: unknown } }).meta
      if (meta?.script) return null
      shapes.push({ id, parent: field(record, 'parentId'), index: field(record, 'index') })
      ties.push([id, field(record, 'parentId')])
      if (effect) {
        const view = shape_view_read((record as { meta?: unknown }).meta, effect.controls)
        if (shape_view_shown(view, effect)) read.wanted.push(id)
      } else if (field(record, 'parentId') === front) {
        read.wanted.push(id)
      }
    } else if (type === 'binding') {
      ties.push([id, field(record, 'fromId')], [id, field(record, 'toId')])
      read.wanted.push(id)
    } else {
      read.loose.push(id)
      continue
    }

    read.lead.set(id, id)
  }

  for (const [a, b] of ties) tie(read.lead, a, b)

  read.wanted.push(...edges(shapes.filter((shape) => !read.lead.has(shape.parent))))
  assert(read.wanted.length <= read.lead.size * 3, 'only shapes and bindings are wanted')
  return read
}

// Splits an opening diff, or returns null when it should be sent whole: it is no plain
// opening, or the first page or view needs all of it.
export function opening_split(diff: OpenDiff, kept?: string): OpeningSplit | null {
  const read = opening_read(diff, kept)

  if (read === null) return null

  const first_sets = new Set(read.wanted.map((id) => lead_of(read.lead, id)))
  const first: Record<string, DiffOp> = {}
  const later = new Map<string, Record<string, DiffOp>>()

  for (const id of read.loose) first[id] = diff[id]!

  for (const id of read.lead.keys()) {
    const set = lead_of(read.lead, id)

    if (first_sets.has(set)) first[id] = diff[id]!
    else {
      const group = later.get(set) ?? {}
      group[id] = diff[id]!
      later.set(set, group)
    }
  }

  // Whole sets to a batch, in the order the drawing gave them.
  const rest: Record<string, DiffOp>[] = []
  let batch: Record<string, DiffOp> = {}
  let records = 0

  for (const set of later.values()) {
    Object.assign(batch, set)
    records += Object.keys(set).length

    if (records >= batch_records) {
      rest.push(batch)
      batch = {}
      records = 0
    }
  }

  assert(records < batch_records, 'a full batch was cut as it filled')

  if (records > 0) rest.push(batch)

  assert(!read.front || Object.hasOwn(first, read.front), 'the chosen page opens with its shapes')
  let sent = Object.keys(first).length
  for (const part of rest) {
    const count = Object.keys(part).length
    assert(count > 0, 'no batch is empty')
    sent += count
  }
  assert(sent === read.loose.length + read.lead.size, 'every opening record has a place')
  return rest.length === 0 ? null : { first, rest, ...(read.front && { front: read.front }) }
}

// The messages to send in place of the room's `data`, or null to send it as it is.
export function opening_parts(data: string, kept?: string): string[] | null {
  assert(typeof data === 'string', 'the room sends text')

  if (!data.startsWith(opening_prefix)) return null

  const message = JSON.parse(data) as { hydrationType?: unknown; diff?: unknown }
  const plain = message.hydrationType === 'wipe_all' && typeof message.diff === 'object'
  if (!plain || message.diff === null) return null

  const split = opening_split(message.diff as OpenDiff, kept)

  if (split === null) return null

  const first = JSON.stringify({
    ...message,
    diff: split.first,
    front: split.front,
    parts: split.rest.length,
  })
  const rest = split.rest.map((diff, part) =>
    JSON.stringify({ type: 'custom', data: { part, diff } }),
  )
  assert(rest.length > 0, 'a split opening has batches')
  return [first, ...rest]
}
