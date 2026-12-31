import { segments_free } from '../shared/ink_points'
import { afterEach, expect, test } from 'bun:test'
import { TLSocketRoom, type RoomSnapshot } from '@tldraw/sync-core'
import {
  createTLSchema,
  DocumentRecordType,
  PageRecordType,
  TLDOCUMENT_ID,
  toRichText,
  type IndexKey,
  type TLRecord,
} from 'tldraw'
import { assert } from '../shared/assert'
import { Prng } from '../simulation/prng'
import { sketch_write } from '../simulation/test_sketch'
import { globals_install, VirtualTime } from '../simulation/virtual_time'
import {
  record_canonical,
  record_hash,
  room_view_create,
  type RoomView,
  type SceneRecord,
} from './native_room_view'
import { controls_project, controls_snapshot } from './native_view_edit'
import { scene_request_parse, type SceneRequest } from './native_scene_request'
import {
  revision_apply,
  revision_edit_plan,
  revision_journal_create,
  revision_journal_decode,
  revision_journal_encode,
  revision_marker,
  revision_revert_plan,
  revision_settle,
  revision_write,
  revisions_retained_max,
  type RevisionConflict,
  type RevisionJournal,
  type RevisionPlan,
  type RevisionWriteResult,
} from './native_edit_revision'

const schema = createTLSchema()
const page_id = PageRecordType.createId('native')
const room_epoch = 'epoch-test'
const id_namespace = 'testns0001'
const board_seed = 4_219

const sync_protocol_version = 8
const human_session = 'ipad'

type Diff = Record<string, ['put', TLRecord] | ['remove']>
type Point = { x: number; y: number; z: number }
type Options = { x?: number; index?: string; parent?: string; points?: Point[] }
type State = { documents: Map<string, string>; document_clock: number }

class Board {
  readonly time = new VirtualTime()
  readonly globals_uninstall: () => void
  readonly room: TLSocketRoom<TLRecord>
  readonly saved: string[] = []
  readonly human_socket = { readyState: 1, send: (_data: string) => {}, close: () => {} }
  journal: RevisionJournal
  client_clock = 0
  request_count = 0

  constructor(seed: number) {
    this.globals_uninstall = globals_install(this.time, new Prng(seed))
    this.room = new TLSocketRoom<TLRecord>({ schema, initialSnapshot: snapshot_seeded() })
    const document_clock = this.room.getCurrentDocumentClock()
    this.journal = revision_journal_create({ room_epoch, id_namespace, document_clock })
    this.human_socket.close = () => {
      this.human_socket.readyState = 3
    }
    this.room.handleSocketConnect({
      sessionId: human_session,
      socket: this.human_socket,
      isReadonly: false,
    })
    this.room.handleSocketMessage(
      human_session,
      JSON.stringify({
        type: 'connect',
        connectRequestId: 'human-connect',
        lastServerClock: 0,
        protocolVersion: sync_protocol_version,
        schema: schema.serialize(),
      }),
    )
  }

  view(): RoomView {
    const viewed = room_view_create(this.room.getCurrentSnapshot(), room_epoch)
    assert(viewed.ok, 'the test room is always readable')
    return viewed.view
  }

  async write(
    action: Parameters<typeof revision_write>[0]['action'],
  ): Promise<RevisionWriteResult> {
    const result = revision_write({
      room: this.room,
      journal: this.journal,
      action,
      save: (journal) => this.saved.push(revision_journal_encode(journal)),
    })
    this.journal = result.journal
    return result
  }

  async edit(value: unknown, request_id?: string): Promise<RevisionWriteResult> {
    const parsed = scene_request_parse(value)
    assert(parsed.ok, `the request parses: ${parsed.ok ? '' : parsed.errors.join('; ')}`)
    this.request_count += 1
    const id = request_id ?? `request-${String(this.request_count).padStart(4, '0')}`
    return this.write({ kind: 'edit', request_id: id, request: parsed.request })
  }

  async revert(sequence: number): Promise<RevisionWriteResult> {
    return this.write({ kind: 'revert', sequence })
  }

  human(diff: Diff): void {
    this.client_clock += 1
    const push = { type: 'push', clientClock: this.client_clock, diff }
    this.room.handleSocketMessage(human_session, JSON.stringify(push))
    assert(this.human_socket.readyState === 1, 'the human session stays open')

    for (const [id, op] of Object.entries(diff)) {
      const record = this.room.getRecord(id)

      if (op[0] === 'remove') assert(record === undefined, `the human removed ${id}`)
      else assert(record !== undefined, `the human put ${id}`)
    }
  }

  human_put(...records: SceneRecord[]): void {
    const diff: Diff = {}

    for (const record of records) diff[record.id] = ['put', record as unknown as TLRecord]

    this.human(diff)
  }

  human_remove(...ids: string[]): void {
    const diff: Diff = {}

    for (const id of ids) diff[id] = ['remove']

    this.human(diff)
  }

  record(id: string): SceneRecord {
    const record = this.room.getRecord(id)
    assert(record !== undefined, `the room holds ${id}`)
    return record as unknown as SceneRecord
  }

  hash(id: string): string {
    return record_hash(this.record(id))
  }

  state(): State {
    const view = this.view()
    const documents = new Map<string, string>()

    for (const [id, document] of view.documents) documents.set(id, record_canonical(document.state))

    return { documents, document_clock: view.document_clock }
  }

  close(): void {
    this.room.close()
    this.globals_uninstall()
  }
}

const boards_open: Board[] = []

afterEach(() => {
  for (const board of boards_open.splice(0)) board.close()
})

function board_open(seed = board_seed): Board {
  const board = new Board(seed)
  boards_open.push(board)
  return board
}

test('a new tap after the controls scan diverges the entire write', async () => {
  const board = board_open()
  const controls = [{ kind: 'toggle', id: 'details', label: 'Details' }]
  const document = board.record(TLDOCUMENT_ID)
  board.human_put({ ...document, meta: { view_controls: controls } })
  const config = controls_snapshot(controls_project(board.record(TLDOCUMENT_ID))!)
  const parsed = scene_request_parse({ adds: [geo('shape:new-box')], deletes: [], updates: [],
    view_controls: { ...config, controls: [] } })
  assert(parsed.ok, 'the request removes the unused control and adds a shape')
  const snapshot = board.room.getCurrentSnapshot()
  board.human_put({ ...geo('shape:human'), meta: {
    view: { on_tap: { control: 'details', value: 'on' } },
  } })
  const result = revision_write({
    room: { storage: board.room.storage, getCurrentSnapshot: () => snapshot },
    journal: board.journal,
    action: { kind: 'edit', request_id: 'race-extra', request: parsed.request },
    save: () => { throw Error('a diverged revision must not be saved') },
  })
  expect(result.kind).toBe('diverged')
  expect(result.journal.entries).toHaveLength(0)
  expect(board.record(TLDOCUMENT_ID).meta).toEqual({ view_controls: controls })
  expect([...board.view().documents.keys()].filter((id) => id.startsWith('shape:'))).toEqual([
    'shape:human',
  ])
})

function snapshot_seeded(): RoomSnapshot {
  const records: TLRecord[] = [
    DocumentRecordType.create({ id: TLDOCUMENT_ID }),
    PageRecordType.create({ id: page_id, name: 'Scene', index: 'a1' as IndexKey }),
  ]
  return {
    clock: 1,
    documentClock: 1,
    documents: records.map((state) => ({ state, lastChangedClock: 1 })),
    schema: schema.serialize(),
    tombstones: {},
  }
}

function shape_base(id: string, type: string, options: Options) {
  return {
    id,
    typeName: 'shape',
    type,
    x: options.x ?? 0,
    y: 0,
    rotation: 0,
    index: options.index ?? 'a1',
    parentId: options.parent ?? page_id,
    isLocked: false,
    opacity: 1,
    meta: {},
  }
}

function stroke(id: string, options: Options = {}): SceneRecord {
  const points = options.points ?? [
    { x: 0, y: 0, z: 0.31 },
    { x: 4.5, y: 1.25, z: 0.47 },
    { x: 9, y: 3.5, z: 0.52 },
  ]
  const props = {
    color: 'black',
    fill: 'none',
    dash: 'draw',
    size: 'm',
    segments: segments_free(points),
    isComplete: true,
    isClosed: false,
    isPen: true,
    scale: 1,
    scaleX: 1,
    scaleY: 1,
  }
  return { ...shape_base(id, 'draw', options), props }
}

function geo(id: string, options: Options = {}): SceneRecord {
  const props = {
    w: 100,
    h: 100,
    geo: 'rectangle',
    dash: 'draw',
    growY: 0,
    flipX: false,
    flipY: false,
    url: '',
    scale: 1,
    color: 'black',
    labelColor: 'black',
    fill: 'none',
    size: 'm',
    font: 'draw',
    align: 'middle',
    verticalAlign: 'middle',
    richText: toRichText(''),
  }
  return { ...shape_base(id, 'geo', options), props }
}

function group(id: string, options: Options = {}): SceneRecord {
  return { ...shape_base(id, 'group', options), props: {} }
}

function arrow(id: string, options: Options = {}): SceneRecord {
  const props = {
    kind: 'arc',
    elbowMidPoint: 0.5,
    dash: 'draw',
    size: 'm',
    fill: 'none',
    color: 'black',
    labelColor: 'black',
    bend: 0,
    start: { x: 0, y: 0 },
    end: { x: 200, y: 0 },
    arrowheadStart: 'none',
    arrowheadEnd: 'arrow',
    richText: toRichText(''),
    labelPosition: 0.5,
    font: 'draw',
    scale: 1,
  }
  return { ...shape_base(id, 'arrow', options), props }
}

function binding(id: string, from_id: string, to_id: string): SceneRecord {
  const props = {
    terminal: 'end',
    normalizedAnchor: { x: 0.5, y: 0.5 },
    isExact: false,
    isPrecise: false,
    snap: 'none',
  }
  return { id, typeName: 'binding', type: 'arrow', fromId: from_id, toId: to_id, meta: {}, props }
}

function update(board: Board, id: string, patch: Record<string, unknown>) {
  return { record: { ...board.record(id), ...patch }, base_hash: board.hash(id) }
}

function removal(board: Board, id: string) {
  return { id, base_hash: board.hash(id) }
}

function request(parts: Partial<SceneRequest>): SceneRequest {
  return { adds: parts.adds ?? [], updates: parts.updates ?? [], deletes: parts.deletes ?? [] }
}

function written(result: RevisionWriteResult): number {
  assert(result.kind === 'written', `the revision landed: ${result.kind}`)
  assert(result.sequence !== null, 'a written revision has a sequence')
  return result.sequence
}

function conflicts(result: RevisionWriteResult): readonly RevisionConflict[] {
  assert(result.plan !== null && result.plan.kind === 'refused', `refused: ${result.kind}`)
  return result.plan.conflicts
}

async function unchanged_by(
  board: Board,
  run: () => Promise<RevisionWriteResult>,
): Promise<RevisionWriteResult> {
  const before = board.state()
  const journal_before = revision_journal_encode(board.journal)
  const saved_count = board.saved.length
  const result = await run()
  expect(result.kind).not.toBe('written')
  expect(board.state()).toEqual(before)
  expect(revision_journal_encode(board.journal)).toBe(journal_before)
  expect(board.saved.length).toBe(saved_count)
  return result
}

function outside_equal(before: State, after: State, ids: ReadonlySet<string>): void {
  for (const [id, bytes] of before.documents) {
    if (!ids.has(id)) expect(after.documents.get(id)).toBe(bytes)
  }

  for (const id of after.documents.keys()) {
    if (!ids.has(id)) expect(before.documents.has(id)).toBe(true)
  }
}

function saved_matches(board: Board): void {
  const last = board.saved[board.saved.length - 1]
  assert(last !== undefined, 'something was saved')
  expect(last).toBe(revision_journal_encode(board.journal))
  const decoded = revision_journal_decode(last)
  assert(decoded.ok, 'the saved journal decodes')
  expect(revision_journal_encode(decoded.journal)).toBe(last)
}

function dangling(board: Board): string[] {
  const view = board.view()
  const found: string[] = []

  for (const [id, document] of view.documents) {
    const state = document.state
    const references =
      state.typeName === 'shape'
        ? [state['parentId']]
        : state.typeName === 'binding'
          ? [state['fromId'], state['toId']]
          : []

    for (const reference of references) {
      if (typeof reference === 'string' && !view.documents.has(reference)) found.push(id)
    }
  }

  return found.sort()
}

const tidied_points: Point[] = [
  { x: 0, y: 0, z: 0.5 },
  { x: 4.5, y: 2, z: 0.5 },
  { x: 9, y: 4, z: 0.5 },
]

test('an agent tidies an original human stroke, and a revert restores its bytes', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough', { index: 'a1' }), stroke('shape:other', { x: 50 }))
  const rough = record_canonical(board.record('shape:rough'))
  const before = board.state()

  const tidy = update(board, 'shape:rough', {
    index: 'a5',
    props: {
      ...(board.record('shape:rough')['props'] as object),
      segments: segments_free(tidied_points),
    },
  })
  const sequence = written(
    await board.edit(request({ adds: [geo('shape:new-box', { index: 'a3' })], updates: [tidy] })),
  )
  saved_matches(board)
  const after = board.state()
  expect(after.document_clock).toBe(before.document_clock + 1)
  const box = `shape:edit-${id_namespace}-1`
  expect(after.documents.has(box)).toBe(true)
  expect(record_canonical(board.record('shape:rough'))).toBe(record_canonical(tidy.record))
  outside_equal(before, after, new Set(['shape:rough', box]))

  board.human_put(stroke('shape:later', { x: 300, index: 'a9' }))
  const later = board.state()
  const reverted = written(await board.revert(sequence))
  saved_matches(board)
  expect(reverted).toBe(sequence + 1)
  expect(record_canonical(board.record('shape:rough'))).toBe(rough)
  expect(board.room.getRecord(box)).toBeUndefined()
  outside_equal(later, board.state(), new Set(['shape:rough', box]))
  expect(board.journal.entries.map((entry) => [entry.sequence, entry.reverted_by])).toEqual([
    [1, 2],
    [2, null],
  ])
})

test('a preview guards even the shapes it only read while a save is in flight', async () => {
  const board = board_open()
  board.human_put(stroke('shape:a'), stroke('shape:b'))
  const reads = [{ id: 'shape:b', base_hash: board.hash('shape:b') }]
  const edit = { ...request({ updates: [update(board, 'shape:a', { x: 21 })] }), reads }
  const before = board.hash('shape:a')
  const snapshot = board.room.getCurrentSnapshot()
  board.human_put({ ...board.record('shape:b'), x: 82 })
  const result = revision_write({
    room: { storage: board.room.storage, getCurrentSnapshot: () => snapshot },
    journal: board.journal,
    action: { kind: 'edit', request_id: 'race-sketch', request: edit },
    save: () => { throw Error('a diverged revision must not be saved') },
  })
  expect(result.kind).toBe('diverged')
  expect(board.hash('shape:a')).toBe(before)
  expect(board.record('shape:b').x).toBe(82)
  const stale = revision_edit_plan(board.journal, board.view(), 'late-sketch', edit)
  expect(stale).toMatchObject({
    kind: 'refused', conflicts: [{ id: 'shape:b', reason: 'stale_base', related_id: null }],
  })
})

test('a stale base refuses the whole edit atomically, whoever changed the record', async () => {
  const board = board_open()
  board.human_put(stroke('shape:a'), stroke('shape:b', { x: 40 }))
  const read_a = update(board, 'shape:a', { x: 5 })
  const read_b = update(board, 'shape:b', { x: 45 })

  board.human_put({ ...board.record('shape:b'), x: 41 })
  const result = await unchanged_by(board, () =>
    board.edit(request({ updates: [read_a, read_b], adds: [geo('shape:new-box')] })),
  )
  expect(conflicts(result)).toEqual([{ id: 'shape:b', reason: 'stale_base', related_id: null }])

  const gone = removal(board, 'shape:a')
  board.human_remove('shape:a')
  const missing = await unchanged_by(board, () => board.edit(request({ deletes: [gone] })))
  expect(conflicts(missing)).toEqual([
    { id: 'shape:a', reason: 'record_missing', related_id: null },
  ])

  const retyped = { record: geo('shape:b', { x: 41 }), base_hash: board.hash('shape:b') }
  const kind = await unchanged_by(board, () => board.edit(request({ updates: [retyped] })))
  expect(conflicts(kind)[0]?.reason).toBe('type_changed')
  written(await board.edit(request({ updates: [update(board, 'shape:b', { x: 60 })] })))
})

test('deletes carry their group and binding closure; reverts restore original ids', async () => {
  const board = board_open()
  board.human_put(
    group('shape:group'),
    stroke('shape:left', { parent: 'shape:group' }),
    stroke('shape:right', { parent: 'shape:group', index: 'a2' }),
    arrow('shape:arrow', { index: 'a3' }),
  )
  board.human_put(binding('binding:tie', 'shape:arrow', 'shape:left'))
  const original = board.state()

  const alone = await unchanged_by(board, () =>
    board.edit(request({ deletes: [removal(board, 'shape:left')] })),
  )
  expect(conflicts(alone)).toEqual([
    { id: 'shape:left', reason: 'dependent_kept', related_id: 'binding:tie' },
  ])

  const sequence = written(
    await board.edit(
      request({
        adds: [group('shape:new-frame', { index: 'a4' })],
        updates: [update(board, 'shape:right', { parentId: 'shape:new-frame' })],
        deletes: [removal(board, 'shape:left'), removal(board, 'binding:tie')],
      }),
    ),
  )
  expect(dangling(board)).toEqual([])
  expect(board.room.getRecord('binding:tie')).toBeUndefined()

  written(await board.revert(sequence))
  expect(board.state().documents).toEqual(original.documents)
  expect(dangling(board)).toEqual([])
})

test('a revert is refused when later work touched its records or depends on them', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const sequence = written(
    await board.edit(
      request({
        adds: [geo('shape:new-box', { index: 'a2' })],
        updates: [update(board, 'shape:rough', { x: 20 })],
      }),
    ),
  )
  const box = `shape:edit-${id_namespace}-1`

  board.human_put(arrow('shape:arrow', { index: 'a3' }))
  board.human_put(binding('binding:human', 'shape:arrow', box))
  const bound = await unchanged_by(board, () => board.revert(sequence))
  expect(conflicts(bound)).toEqual([
    { id: box, reason: 'dependent_kept', related_id: 'binding:human' },
  ])
  board.human_remove('binding:human')

  const revised = board.record('shape:rough')
  board.human_put({ ...revised, x: 99 })
  board.human_put(revised)
  const touched = await unchanged_by(board, () => board.revert(sequence))
  expect(conflicts(touched)).toEqual([
    { id: 'shape:rough', reason: 'changed_since', related_id: null },
  ])

  const box_record = board.record(box)
  board.human_remove(box)
  const deleted = await unchanged_by(board, () => board.revert(sequence))
  expect(
    conflicts(deleted)
      .map((conflict) => conflict.id)
      .sort(),
  ).toEqual([box, 'shape:rough'])
  board.human_put(box_record)
  expect(conflicts(await unchanged_by(board, () => board.revert(sequence))).length).toBe(2)
  expect(board.record(box)).toEqual(box_record)
})

test('a revert never resurrects a stroke the human deleted again after the agent', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'), stroke('shape:other', { x: 40 }))
  const rough = board.record('shape:rough')
  const sequence = written(await board.edit(request({ deletes: [removal(board, 'shape:rough')] })))

  board.human_put(rough)
  board.human_remove('shape:rough')
  const result = await unchanged_by(board, () => board.revert(sequence))
  expect(conflicts(result)).toEqual([
    { id: 'shape:rough', reason: 'changed_since', related_id: null },
  ])
  expect(board.room.getRecord('shape:rough')).toBeUndefined()
})

test('undoing two edits of one stroke works newest first and restores the original', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const original = record_canonical(board.record('shape:rough'))
  const first = written(
    await board.edit(request({ updates: [update(board, 'shape:rough', { x: 10 })] })),
  )
  const second = written(
    await board.edit(request({ updates: [update(board, 'shape:rough', { x: 20 })] })),
  )

  const early = await unchanged_by(board, () => board.revert(first))
  expect(conflicts(early)[0]?.reason).toBe('changed_since')

  written(await board.revert(second))
  expect(board.record('shape:rough')['x']).toBe(10)
  written(await board.revert(first))
  expect(record_canonical(board.record('shape:rough'))).toBe(original)
})

test('repeated requests and reverts answer from the journal; redo reverts a revert', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const value = request({
    adds: [geo('shape:new-box', { index: 'a2' })],
    updates: [update(board, 'shape:rough', { x: 30 })],
  })
  const sequence = written(await board.edit(value, 'request-repeat'))
  const box = `shape:edit-${id_namespace}-1`

  const replay = await unchanged_by(board, () => board.edit(value, 'request-repeat'))
  expect([replay.kind, replay.sequence]).toEqual(['replayed', sequence])
  const reused = await unchanged_by(board, () =>
    board.edit(request({ adds: [geo('shape:new-other')] }), 'request-repeat'),
  )
  expect([reused.kind, reused.plan]).toEqual([
    'unavailable',
    { kind: 'unavailable', problem: 'request_id_reused' },
  ])

  const undo = written(await board.revert(sequence))
  const again = await unchanged_by(board, () => board.revert(sequence))
  expect([again.kind, again.sequence]).toEqual(['already_reverted', undo])

  const redone = board.state()
  const redo = written(await board.revert(undo))
  expect(board.record('shape:rough')['x']).toBe(30)
  expect(board.record(box)['typeName']).toBe('shape')
  outside_equal(redone, board.state(), new Set(['shape:rough', box]))
  written(await board.revert(redo))
  expect(board.room.getRecord(box)).toBeUndefined()

  const same = update(board, 'shape:rough', {})
  expect((await unchanged_by(board, () => board.edit(request({ updates: [same] })))).kind).toBe(
    'unchanged',
  )
})

test('the journal retains eight revisions; older ones expire, unknown ones refuse', async () => {
  const board = board_open()

  for (let index = 0; index <= revisions_retained_max; index += 1) {
    written(await board.edit(request({ adds: [geo('shape:new-box', { x: index * 120 })] })))
  }

  expect(board.journal.entries.map((entry) => entry.sequence)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
  expect((await unchanged_by(board, () => board.revert(1))).kind).toBe('expired')
  expect((await unchanged_by(board, () => board.revert(10))).kind).toBe('unknown')

  expect(board.room.getRecord(`shape:edit-${id_namespace}-1`)).toBeDefined()
  written(await board.revert(2))
  expect(board.room.getRecord(`shape:edit-${id_namespace}-2`)).toBeUndefined()
  expect(board.journal.entries[0]?.sequence).toBe(3)
  saved_matches(board)
})

function legacy_intent(journal: RevisionJournal, plan: RevisionPlan): string {
  assert(plan.entry.sequence === journal.sequence_next, 'the plan is current')
  assert(plan.entry.write_clock > journal.clock_observed, 'the write would advance the clock')
  const { entry, id_sequence_next } = plan
  const changes = entry.changes.map(({ id, before, after }) => [id, before, after])
  const pending = { entry: { ...entry, changes }, id_sequence_next }
  return JSON.stringify({ ...JSON.parse(revision_journal_encode(journal)), id_sequence_next,
    pending })
}

test('a restart settles a pending revision from the room and never reuses minted ids', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const parsed = request({
    adds: [geo('shape:new-box', { index: 'a2' })],
    updates: [update(board, 'shape:rough', { x: 70 })],
  })
  const planned = revision_edit_plan(board.journal, board.view(), 'request-crash', parsed)
  assert(planned.kind === 'planned', 'the edit is plannable')
  const saved_intent = legacy_intent(board.journal, planned.plan)
  sketch_write(board.room, (store) => {
    const clock = board.room.getCurrentDocumentClock()
    expect(revision_apply(store, planned.plan, clock)).toBe('applied')
  })

  const restarted = new TLSocketRoom<TLRecord>({
    schema,
    initialSnapshot: board.room.getCurrentSnapshot(),
  })
  const viewed = room_view_create(restarted.getCurrentSnapshot(), room_epoch)
  const decoded = revision_journal_decode(saved_intent)
  assert(viewed.ok && decoded.ok, 'both survive the restart')
  const settled = revision_settle(decoded.journal, viewed.view)
  assert(settled.ok, 'the lineage is unchanged')
  restarted.close()
  expect(settled.journal.entries.map((entry) => entry.request_id)).toEqual(['request-crash'])
  board.journal = settled.journal
  written(await board.revert(1))
  expect(board.record('shape:rough')['x']).toBe(0)

  const second = revision_edit_plan(
    board.journal,
    board.view(),
    'request-lost',
    request({
      adds: [geo('shape:new-lost')],
    }),
  )
  assert(second.kind === 'planned', 'the add is plannable')
  const reserved = revision_journal_decode(legacy_intent(board.journal, second.plan))
  assert(reserved.ok, 'the plan is current')
  const recovered = revision_settle(reserved.journal, board.view())
  assert(recovered.ok, 'the lineage is unchanged')
  expect(recovered.journal.entries.length).toBe(2)
  expect(recovered.journal.sequence_next).toBe(3)
  board.journal = recovered.journal
  written(await board.edit(request({ adds: [geo('shape:new-later')] })))
  expect(board.room.getRecord(`shape:edit-${id_namespace}-3`)).toBeDefined()
  expect(board.room.getRecord(`shape:edit-${id_namespace}-2`)).toBeUndefined()
})

function restarted_view(snapshot: RoomSnapshot): RoomView {
  const clock = Math.max(snapshot.clock ?? 0, snapshot.documentClock ?? 0) + 1_000
  const room = new TLSocketRoom<TLRecord>({
    schema,
    initialSnapshot: { ...snapshot, clock, tombstones: {}, tombstoneHistoryStartsAtClock: clock },
  })
  const viewed = room_view_create(room.getCurrentSnapshot(), room_epoch)
  room.close()
  assert(viewed.ok, 'the restarted room is readable')
  expect(viewed.view.tombstones.size).toBe(0)
  return viewed.view
}

function marker_replaced(snapshot: RoomSnapshot, marker: unknown, clock_shift = 0): RoomSnapshot {
  const documents = snapshot.documents.map((document) => {
    if (document.state.id !== TLDOCUMENT_ID) return document

    const state = document.state as TLRecord
    assert(state.typeName === 'document', 'the document record is a document')
    const meta = { ...state.meta, native_revision: marker as never }
    const lastChangedClock = document.lastChangedClock + clock_shift
    return { state: { ...state, meta }, lastChangedClock }
  })
  expect(documents.length).toBe(snapshot.documents.length)
  return { ...snapshot, documents }
}

test('a delete-only revision is recognized after a restart by its exact marker only', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const parsed = request({ deletes: [removal(board, 'shape:rough')] })
  const planned = revision_edit_plan(board.journal, board.view(), 'request-delete', parsed)
  assert(planned.kind === 'planned', 'the delete is plannable')
  const intended = revision_journal_decode(legacy_intent(board.journal, planned.plan))
  assert(intended.ok, 'the plan is current')
  const marker = revision_marker(room_epoch, planned.plan.entry)
  sketch_write(board.room, (store) => {
    const clock = board.room.getCurrentDocumentClock()
    expect(revision_apply(store, planned.plan, clock)).toBe('applied')
    const document = store.get(TLDOCUMENT_ID)
    assert(document !== null && document.typeName === 'document', 'the room has its document')
    store.put({ ...document, meta: { ...document.meta, native_revision: marker } })
  })

  const saved = board.room.getCurrentSnapshot()
  const settle = (snapshot: RoomSnapshot) => {
    const settled = revision_settle(intended.journal, restarted_view(snapshot))
    assert(settled.ok, 'the lineage is unchanged')
    expect(settled.journal.pending).toBeNull()
    return settled.journal
  }
  const recovered = settle(saved)
  expect(recovered.entries.map((entry) => entry.request_id)).toEqual(['request-delete'])
  expect(recovered.sequence_next).toBe(2)

  const controls: [string, RoomSnapshot][] = [
    ['no marker', marker_replaced(saved, undefined)],
    ['replaced room', marker_replaced(saved, { ...marker, room_epoch: 'epoch-other' })],
    ['other request', marker_replaced(saved, { ...marker, request_hash: 'f'.repeat(64) })],
    ['other clock', marker_replaced(saved, { ...marker, write_clock: marker.write_clock - 1 })],
    ['other sequence', marker_replaced(saved, { ...marker, sequence: 2 })],
    ['page fields only', marker_replaced(saved, { sequence: 1, reverts: null })],
    ['later document edit', marker_replaced(saved, marker, 1)],
  ]

  for (const [name, snapshot] of controls) {
    const journal = settle(snapshot)
    expect([name, journal.entries.length, journal.sequence_next]).toEqual([name, 0, 1])
  }

  const reverting = revision_revert_plan(recovered, restarted_view(saved), 1)
  assert(reverting.kind === 'refused', `the revert is refused: ${reverting.kind}`)
  expect(reverting.conflicts).toEqual([
    { id: 'shape:rough', reason: 'changed_since', related_id: null },
  ])
})

test('a failed intent save or a diverged write leaves the room and journal untouched', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const before = board.state()
  const journal_before = board.journal
  const failing = () => revision_write({
    room: board.room,
    journal: board.journal,
    action: {
      kind: 'edit',
      request_id: 'request-disk',
      request: request({ updates: [update(board, 'shape:rough', { x: 5 })] }),
    },
    save: () => { throw new Error('disk full') },
  })
  expect(failing).toThrow('disk full')
  expect(board.state()).toEqual(before)
  expect(board.journal).toBe(journal_before)

  const planned = revision_edit_plan(
    journal_before,
    board.view(),
    'request-race',
    request({
      updates: [update(board, 'shape:rough', { x: 6 })],
    }),
  )
  assert(planned.kind === 'planned', 'the edit is plannable')
  const intended = revision_journal_decode(legacy_intent(journal_before, planned.plan))
  assert(intended.ok, 'the plan is current')
  board.human_put({ ...board.record('shape:rough'), x: 7 })
  const raced = board.state()
  sketch_write(board.room, (store) => {
    const clock = board.room.getCurrentDocumentClock()
    expect(revision_apply(store, planned.plan, clock)).toBe('diverged')
  })
  expect(board.state()).toEqual(raced)
  const settled = revision_settle(intended.journal, board.view())
  assert(settled.ok, 'the lineage is unchanged')
  expect(settled.journal.entries).toEqual([])
  expect(settled.journal.pending).toBeNull()
})

test('a replaced or rolled-back room lineage plans and settles nothing', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  written(await board.edit(request({ updates: [update(board, 'shape:rough', { x: 1 })] })))
  const view = board.view()
  const other = { ...view, room_epoch: 'epoch-other' }
  const rolled = { ...view, document_clock: 1, clock: 1 }
  expect(revision_revert_plan(board.journal, other, 1)).toEqual({
    kind: 'unavailable',
    problem: 'room_epoch_mismatch',
  })
  expect(revision_revert_plan(board.journal, rolled, 1)).toEqual({
    kind: 'unavailable',
    problem: 'room_clock_regressed',
  })
  expect(revision_settle({ ...board.journal, pending: null }, rolled)).toEqual({
    ok: false,
    problem: 'room_clock_regressed',
  })
})

test('damaged saved journals are refused with a reason', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  written(await board.edit(request({ updates: [update(board, 'shape:rough', { x: 1 })] })))
  const text = revision_journal_encode(board.journal)
  const json = JSON.parse(text) as Record<string, unknown>
  const entry = (json['entries'] as Record<string, unknown>[])[0]!
  const damaged: [string, unknown][] = [
    ['not json', null],
    ['format', { ...json, format: 'other' }],
    ['sequence', { ...json, sequence_next: 0 }],
    ['order', { ...json, sequence_next: 1 }],
    ['unobserved', { ...json, clock_observed: 0 }],
    ['request', { ...json, entries: [{ ...entry, request_id: 'x' }] }],
    [
      'record',
      { ...json, entries: [{ ...entry, changes: [['shape:a', { id: 'shape:b' }, null]] }] },
    ],
    ['empty', { ...json, entries: [{ ...entry, changes: [] }] }],
    ['pending', { ...json, pending: { entry, id_sequence_next: 1 } }],
  ]

  for (const [name, value] of damaged) {
    const decoded = revision_journal_decode(name === 'not json' ? '{' : JSON.stringify(value))
    expect([name, decoded.ok]).toEqual([name, false])
  }

  expect(revision_journal_decode(text).ok).toBe(true)
})

const replay_seeds_first = 1
const replay_seeds_count = 16
const replay_steps = 40
const replay_seeds_kept: number[] = []

function pick<T>(prng: Prng, items: readonly T[]): T | null {
  return items.length === 0 ? null : items[prng.below(items.length)]!
}

function shapes(board: Board): string[] {
  return [...board.view().documents.values()]
    .filter((document) => document.state.typeName === 'shape')
    .map((document) => document.state.id)
    .sort()
}

function human_step(board: Board, prng: Prng, step: number): void {
  const target = pick(prng, shapes(board))
  const roll = prng.below(3)

  if (target === null || roll === 0) {
    board.human_put(
      stroke(`shape:human-${step}`, { x: prng.below(500), index: `a${1 + prng.below(8)}` }),
    )
  } else if (roll === 1) {
    board.human_put({ ...board.record(target), x: prng.below(500) })
  } else {
    board.human_remove(target)
  }
}

type Tally = { edits: number; reverts: number; refusals: number }

async function agent_step(board: Board, prng: Prng, step: number, tally: Tally): Promise<void> {
  const before = board.state()
  const saved_count = board.saved.length
  const target = pick(prng, shapes(board))
  const retained = board.journal.entries.map((entry) => entry.sequence)
  const revert = prng.chance(0.4) ? pick(prng, retained) : null
  let result: RevisionWriteResult

  if (revert !== null) {
    result = await board.revert(revert)
  } else {
    const updates = target === null ? [] : [update(board, target, { x: prng.below(500) })]
    const deletes = target !== null && prng.chance(0.3) ? [removal(board, target)] : []
    const adds = [stroke(`shape:new-${step}`, { points: tidied_points })]
    result = await board.edit(
      deletes.length > 0 ? request({ adds, deletes }) : request({ adds, updates }),
    )
  }

  if (result.kind !== 'written') {
    expect(board.state()).toEqual(before)
    expect(board.saved.length).toBe(saved_count)
    tally.refusals += 1
    return
  }

  const entry = board.journal.entries[board.journal.entries.length - 1]!

  if (entry.reverts === null) tally.edits += 1
  else tally.reverts += 1

  const after = board.state()
  outside_equal(before, after, new Set(entry.changes.map((change) => change.id)))

  for (const change of entry.changes) {
    const bytes = change.after === null ? undefined : record_canonical(change.after)
    expect(after.documents.get(change.id)).toBe(bytes)
  }

  expect(dangling(board)).toEqual([])
  saved_matches(board)
}

test('seeded human and agent interleavings never change untracked records', async () => {
  const seeds = [...replay_seeds_kept]
  const tally: Tally = { edits: 0, reverts: 0, refusals: 0 }

  for (let seed = replay_seeds_first; seed < replay_seeds_first + replay_seeds_count; seed += 1) {
    seeds.push(seed)
  }

  for (const seed of seeds) {

    const board = new Board(seed)
    const prng = new Prng(seed)

    try {
      for (let step = 0; step < replay_steps; step += 1) {
        if (prng.chance(0.5)) human_step(board, prng, step)
        else await agent_step(board, prng, step, tally)
      }
    } catch (error) {
      throw new Error(`replay seed ${seed}: ${String(error)}`)
    } finally {
      board.close()
    }
  }

  expect(tally.edits).toBeGreaterThan(50)
  expect(tally.reverts).toBeGreaterThan(10)
  expect(tally.refusals).toBeGreaterThan(10)
})

function sketch_caption(
  id: string,
  roles: Record<string, string[]>,
  source: string,
  writable: string[] = [],
): SceneRecord {
  return {
    ...stroke(id),
    meta: { sketch: { action: 'Play', source, roles, controls: Object.keys(roles), writable } },
  }
}

test('one-edit sketch rewrites role placeholders only and keeps source intact', async () => {
  const board = new Board(board_seed + 77)
  try {
    const pad = stroke('shape:new-pad')
    const source = '// shape:new-pad stays untouched in source\nboard.on("tap", () => {})'
    const cap = sketch_caption('shape:new-cap', { Pad: ['shape:new-pad'] }, source)
    const planned = revision_edit_plan(board.journal, board.view(), 'req-sketch-1', request({
      adds: [pad, cap],
    }))
    expect(planned.kind).toBe('planned')
    const written = await board.edit(request({ adds: [pad, cap] }))
    expect(written.kind).toBe('written')
    if (planned.kind !== 'planned') return
    const pad_id = planned.plan.minted.find((m) => m.placeholder === 'shape:new-pad')!.id
    const cap_id = planned.plan.minted.find((m) => m.placeholder === 'shape:new-cap')!.id
    const stored = board.view().documents.get(cap_id)!.state
    const sketch = (stored.meta as Record<string, any>).sketch
    expect(sketch.roles).toEqual({ Pad: [pad_id] })
    expect(sketch.source).toBe(source)
  } finally {
    board.close()
  }
})

test('sketch validation refuses missing, locked-writable and cross-page roles', async () => {
  const board = new Board(board_seed + 78)
  const source = 'board.on("tap", () => {})'
  try {
    const missing = sketch_caption('shape:new-bad', { Pad: ['shape:does-not-exist'] }, source)
    const planned = revision_edit_plan(board.journal, board.view(), 'req-sketch-bad', request({
      adds: [missing],
    }))
    expect(planned.kind).toBe('refused')
    if (planned.kind === 'refused') {
      expect(planned.conflicts[0]).toMatchObject({
        reason: 'invalid_sketch',
        related_id: 'shape:does-not-exist',
      })
    }

    const locked: SceneRecord = { ...stroke('shape:new-locked'), isLocked: true }
    const locked_write = sketch_caption('shape:new-wcap', { Pad: ['shape:new-locked'] }, source, [
      'Pad',
    ])
    expect((await board.edit(request({ adds: [locked, locked_write] }))).kind).toBe('refused')

    const other_page: SceneRecord = {
      id: 'page:new-other',
      typeName: 'page',
      name: 'Other',
      index: 'a2',
      meta: {},
    }
    const other_pad = stroke('shape:new-opad', { parent: 'page:new-other' })
    const cross = sketch_caption('shape:new-xcap', { Pad: ['shape:new-opad'] }, source)
    expect((await board.edit(request({ adds: [other_page, other_pad, cross] }))).kind).toBe(
      'refused',
    )
  } finally {
    board.close()
  }
})

test('a revert is refused while a later edit restored the same bytes', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const original = record_canonical(board.record('shape:rough'))
  const first = written(
    await board.edit(request({ updates: [update(board, 'shape:rough', { x: 10 })] })),
  )
  const second = written(
    await board.edit(request({ updates: [update(board, 'shape:rough', { x: 20 })] })),
  )
  const third = written(
    await board.edit(request({ updates: [update(board, 'shape:rough', { x: 10 })] })),
  )

  const refused = await unchanged_by(board, () => board.revert(first))
  expect(conflicts(refused)).toEqual([
    { id: 'shape:rough', reason: 'changed_since', related_id: null },
  ])

  written(await board.revert(third))
  written(await board.revert(second))
  written(await board.revert(first))
  expect(record_canonical(board.record('shape:rough'))).toBe(original)
})

test('an add beside a delete or update of the id it mints is refused', async () => {
  const board = board_open()
  const minted = `shape:edit-${id_namespace}-1`
  const base_hash = '0'.repeat(64)

  const missing = await unchanged_by(board, () =>
    board.edit(request({ deletes: [{ id: minted, base_hash }] })),
  )
  expect(conflicts(missing)).toEqual([
    { id: minted, reason: 'record_missing', related_id: null },
  ])

  const deleted = await unchanged_by(board, () =>
    board.edit(
      request({
        adds: [geo('shape:new-box')],
        deletes: [{ id: minted, base_hash }],
      }),
    ),
  )
  expect(conflicts(deleted)).toEqual([
    { id: minted, reason: 'id_in_use', related_id: null },
    { id: minted, reason: 'record_missing', related_id: null },
  ])

  const updated = await unchanged_by(board, () =>
    board.edit(
      request({
        adds: [geo('shape:new-other')],
        updates: [{ record: geo(minted), base_hash }],
      }),
    ),
  )
  expect(conflicts(updated)).toEqual([
    { id: minted, reason: 'id_in_use', related_id: null },
    { id: minted, reason: 'record_missing', related_id: null },
  ])
})

test('minted ids skip records and tombstones already holding the next id', async () => {
  const board = board_open()
  const tombstoned = `shape:edit-${id_namespace}-1`
  board.human_put(geo(tombstoned))
  board.human_remove(tombstoned)
  written(await board.edit(request({ adds: [geo('shape:new-box')] })))
  expect(board.room.getRecord(tombstoned)).toBeUndefined()
  expect(board.room.getRecord(`shape:edit-${id_namespace}-2`)).toBeDefined()

  const live = `shape:edit-${id_namespace}-3`
  board.human_put(geo(live, { x: 60 }))
  written(await board.edit(request({ adds: [geo('shape:new-other')] })))
  expect(board.record(live).x).toBe(60)
  expect(board.room.getRecord(`shape:edit-${id_namespace}-4`)).toBeDefined()
})

test('a hidden guest view mark cannot block a controls edit', async () => {
  const board = board_open()
  const controls = [{ kind: 'toggle', id: 'details', label: 'Details' }]
  board.human_put({
    ...geo('shape:guest-view'),
    meta: {
      guest: { id: '0123456789abcdef', name: 'Guest' },
      view: { visible_when: [{ control: 'missing', values: ['on'] }] },
    },
  })
  const config = controls_snapshot(controls_project(board.record(TLDOCUMENT_ID))!)
  const parsed = scene_request_parse({
    adds: [],
    updates: [],
    deletes: [],
    view_controls: { ...config, controls },
  })
  assert(parsed.ok, 'the controls edit parses')
  const sequence = written(await board.edit(parsed.request))
  expect(sequence).toBe(1)
  expect(board.record(TLDOCUMENT_ID).meta).toEqual({ view_controls: controls })
})

test('a journal saved by 1.13.0 with labels it allowed still decodes', () => {
  const controls = [
    { id: 'bidi', kind: 'toggle' as const, label: 'Safe\u202edangerous' },
    { id: 'line', kind: 'toggle' as const, label: 'First\u2028second' },
    { id: 'tab', kind: 'toggle' as const, label: 'Tab\tlabel' },
    { id: 'invisible', kind: 'toggle' as const, label: '\u200b' },
  ]
  const journal: RevisionJournal = {
    ...revision_journal_create({ room_epoch, id_namespace, document_clock: 0 }),
    clock_observed: 1,
    sequence_next: 2,
    entries: [
      {
        sequence: 1,
        request_id: 'old-label-0001',
        request_hash: 'a'.repeat(64),
        reverts: null,
        reverted_by: null,
        write_clock: 1,
        changes: [
          {
            id: TLDOCUMENT_ID,
            before: { id: TLDOCUMENT_ID, typeName: 'view_controls' },
            after: { id: TLDOCUMENT_ID, typeName: 'view_controls', controls },
          },
        ],
      },
    ],
  }
  const decoded = revision_journal_decode(revision_journal_encode(journal))
  expect(decoded.ok).toBe(true)
})

test('an agent edit cannot add or change guest metadata on a shape', async () => {
  const board = board_open()
  board.human_put(stroke('shape:rough'))
  const bad = [null, 'x', [], { id: 'bad', name: 'Guest' }, { id: '0123456789abcdef' }]

  for (const guest of bad) {
    const result = await unchanged_by(board, () =>
      board.edit(request({ updates: [update(board, 'shape:rough', { meta: { guest } })] })),
    )
    expect(result.kind).toBe('refused')
    expect(conflicts(result)).toEqual([
      { id: 'shape:rough', reason: 'guest_stamp', related_id: null },
    ])
  }

  for (const guest of [null, { id: '0123456789abcdef', name: 'Guest' }]) {
    const added = request({ adds: [{ ...geo('shape:new-guest-box'), meta: { guest } }] })
    const result = await unchanged_by(board, () => board.edit(added))
    expect(result.kind).toBe('refused')
    expect(conflicts(result)).toMatchObject([{ reason: 'guest_stamp', related_id: null }])
  }

  board.human_put({ ...stroke('shape:rough'), meta: { guest: null } })
  written(await board.edit(request({ updates: [update(board, 'shape:rough', { meta: {} })] })))
  expect(board.record('shape:rough')['meta']).toEqual({})
})

const place_body = (base_sequence: number, page: string) =>
  (request_id: string, meta: object) => ({
    request_id, base_sequence, updates: [], deletes: [],
    adds: [{ ...geo('shape:new-plant', { parent: page }), meta }],
  })

test('an owner sync copy cannot activate a guest stamp planted by an older release', async () => {
  const [tls, mp, wb, sim, vt, reg, route] = await Promise.all([
    import('@tldraw/tlschema'), import('../shared/multiplayer'), import('../shared/whiteboard'),
    import('../simulation/simulated_registry'), import('../simulation/virtual_time'),
    import('./board_registry'), import('./http_whiteboard'),
  ])
  const key = '6'.repeat(64)
  const owner = 'copy-owner'
  const env = sim.registry_environment_simulated(new vt.VirtualTime())
  const registry = reg.BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from(key))
    const ask = (action: string, token: string, value?: unknown) => {
      const body = value === undefined ? undefined : JSON.stringify(value)
      return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
        method: body ? 'POST' : 'GET',
        body,
        headers: {
          authorization: `Bearer ${token}`, 'x-board-owner': owner,
          ...(body && {
            'content-type': 'application/json',
            'content-length': `${Buffer.byteLength(body)}`,
          }),
        },
      })
    }
    const link = await route.whiteboard_route(
      ask('link', key, { owner, protocol: wb.whiteboard_protocol }),
      registry, 'default', key, true,
    )
    const binding = (await link.json()) as { session: string; token: string }
    const run = async (action: string, body?: unknown) => {
      const answer = await route.whiteboard_route(
        ask(`${action}?session=${binding.session}`, binding.token, body),
        registry, binding.session, key, true,
      )
      return { status: answer.status, body: (await answer.json()) as Record<string, any> }
    }
    const first = await run('native/scene')
    const page = (first.body.records as { id: string; typeName: string }[])
      .find((record) => record.typeName === 'page')!
    const guest = { id: 'aaaaaaaaaaaaaaaa', name: 'Sam' }
    const place = place_body(first.body.base_sequence, page.id)
    expect((await run('native/edit', place('copy_stamp_1', { guest }))).status).toBe(409)
    const added = await run('native/edit', place('copy_stamp_2', {}))
    const minted = (added.body.minted as { id: string }[])[0]!.id
    const lookup = registry.board(binding.session)
    if (lookup.kind !== 'board') throw new Error('board')
    const live_board = lookup.board
    const found = live_board.shapes().find((shape) => shape.id === minted)!
    const planted = { ...(found as unknown as Record<string, unknown>), meta: { guest } }
    const socket = { readyState: 1, send() {}, close() { this.readyState = 3 } }
    expect(live_board.session_open('owner-copy', 'draw', socket as never)).toBe(true)
    const send = (message: object) =>
      live_board.session_message('owner-copy', socket as never, JSON.stringify(message))
    send({ type: 'connect', connectRequestId: 'owner-copy', lastServerClock: 0,
      protocolVersion: 8, schema: tls.createTLSchema().serialize() })
    const copy = { ...planted, id: 'shape:owner_copy', x: 40 }
    send({ type: 'push', clientClock: 1, diff: { [minted]: ['put', planted] } })
    send({ type: 'push', clientClock: 2, diff: { [copy.id]: ['put', copy] } })
    const [plant, live] = [minted, copy.id].map((id) =>
      live_board.shapes().find((shape) => shape.id === id))
    expect(mp.shape_guest_planted(plant)).toBe(true)
    expect(live).toBeDefined()
    expect(mp.shape_guest_stamp(live)).toBeNull()
    expect(mp.shape_is_guest(live)).toBe(false)
  } finally {
    registry.close()
  }
})

test('an edit refuses self-bound and cyclic arrow bindings', async () => {
  const board = board_open()
  board.human_put(
    stroke('shape:left'),
    arrow('shape:arrow-a', { index: 'a2' }),
    arrow('shape:arrow-b', { index: 'a3' }),
  )
  const self = await unchanged_by(board, () =>
    board.edit(request({ adds: [binding('binding:new-self', 'shape:arrow-a', 'shape:arrow-a')] })),
  )
  expect(conflicts(self).map((conflict) => conflict.reason)).toEqual(['binding_endpoint_invalid'])

  const wrong_from = await unchanged_by(board, () =>
    board.edit(request({ adds: [binding('binding:new-bad', 'shape:left', 'shape:arrow-a')] })),
  )
  expect(conflicts(wrong_from).map((conflict) => conflict.reason)).toEqual([
    'binding_endpoint_invalid',
  ])

  written(
    await board.edit(
      request({ adds: [binding('binding:new-forward', 'shape:arrow-a', 'shape:arrow-b')] }),
    ),
  )

  const cycle = await unchanged_by(board, () =>
    board.edit(request({ adds: [binding('binding:new-cycle', 'shape:arrow-b', 'shape:arrow-a')] })),
  )
  expect(conflicts(cycle).map((conflict) => conflict.reason)).toEqual(['binding_endpoint_invalid'])

  written(
    await board.edit(
      request({ adds: [binding('binding:new-target', 'shape:arrow-b', 'shape:left')] }),
    ),
  )
})

test('an update cannot close a parent cycle through an unchanged child', async () => {
  const board = board_open()
  board.human_put(group('shape:outer'))
  board.human_put(stroke('shape:inner', { parent: 'shape:outer', index: 'a2' }))
  const before = board.state()
  const result = await unchanged_by(board, () =>
    board.edit(
      request({ updates: [update(board, 'shape:outer', { parentId: 'shape:inner' })] }),
    ),
  )
  expect(result.kind).toBe('refused')
  expect(conflicts(result)).toEqual([
    { id: 'shape:outer', reason: 'parent_cycle', related_id: 'shape:outer' },
  ])
  expect(board.state()).toEqual(before)

  const deep = board_open()
  let parent: string = page_id
  const records: SceneRecord[] = []
  for (let depth = 0; depth < 65; depth += 1) {
    const id = `shape:nested-${depth}`
    records.push(group(id, { parent }))
    parent = id
  }
  deep.human_put(...records)
  deep.human_put(geo('shape:leaf', { parent }))
  const written_deep = await deep.edit(
    request({ updates: [update(deep, 'shape:leaf', { x: 4 })] }),
  )
  expect(written_deep.kind).toBe('written')
})

test('taking back an agent page never leaves the board without a page', async () => {
  const board = board_open()
  const page: SceneRecord = {
    id: 'page:new-plan',
    typeName: 'page',
    name: 'Plan',
    index: 'a2',
    meta: {},
  }
  const added = await board.edit(request({ adds: [page] }))
  const sequence = written(added)
  const planned = added.plan
  assert(planned !== null && planned.kind === 'planned', 'the page add is planned')
  const made = planned.plan.minted.find((mint) => mint.placeholder === 'page:new-plan')?.id
  assert(made !== undefined, 'the page is minted')

  board.human_remove(page_id)
  const pages = () =>
    [...board.view().documents.values()]
      .filter((document) => document.state.typeName === 'page')
      .map((document) => document.state.id)
  expect(pages()).toEqual([made])

  const reverted = await unchanged_by(board, () => board.revert(sequence))
  expect(conflicts(reverted)).toEqual([{ id: made, reason: 'page_required', related_id: null }])
  expect(pages()).toEqual([made])
})
