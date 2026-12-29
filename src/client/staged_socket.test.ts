// A drawing with views opened in parts, by the real sync client against the real room, split
// as the board splits it. Whatever happens while the parts arrive (the board changes the
// drawing, the person draws or erases, the connection drops), the page ends with exactly the
// board's drawing, never holds part of a group on the way, and opening writes nothing to the
// board. A page that already held a drawing is never given one in parts.
// Method: an in-process room and client on virtual time; the test hands out each batch's turn.

import { afterEach, expect, test } from 'bun:test'
import { TLSocketRoom, TLSyncClient, type RoomSnapshot } from '@tldraw/sync-core'
import {
  atom,
  createShapeId,
  createTLSchema,
  createTLStore,
  DocumentRecordType,
  PageRecordType,
  TLDOCUMENT_ID,
  toRichText,
  type IndexKey,
  type TLRecord,
  type TLShape,
  type TLShapeId,
  type TLStore,
} from 'tldraw'
import { after_arrival, loadings } from './board_loading'
import { index_key } from '../server/canvas_records'
import { ClientSocket } from '../simulation/simulated_client'
import { Prng } from '../simulation/prng'
import { globals_install, VirtualTime } from '../simulation/virtual_time'
import { batch_records as stage_batch_records, opening_parts } from '../server/opening_parts'
import { SyncJoin, join_take } from './sync_join'
import { SavedOpenings, Resume } from './sync_resume'
import { clock_unreached, message_aside, StagedSocket, turns_before_rest } from './staged_socket'

const schema = createTLSchema()
const page_id = PageRecordType.createId('page')
const controls = [
  {
    id: 'season',
    kind: 'choice',
    label: 'Season',
    options: [
      { value: 'summer', label: 'Summer' },
      { value: 'winter', label: 'Winter' },
    ],
  },
]
const winter = {
  view: { visible_when: [{ control: 'season', values: ['winter'] }] },
}
const cards_count = 400

type Made = { parent?: TLShapeId; meta?: TLShape['meta']; group?: boolean }

function made(id: TLShapeId, index: string, options: Made = {}): TLShape {
  const base = { x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1 }
  const placed = {
    id,
    typeName: 'shape',
    index: index as IndexKey,
    meta: options.meta ?? {},
  }
  const parentId = options.parent ?? page_id

  if (options.group)
    return {
      ...base,
      ...placed,
      parentId,
      type: 'group',
      props: {},
    } as TLShape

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
  return { ...base, ...placed, parentId, type: 'geo', props } as TLShape
}

const card = (n: number) => createShapeId(`card-${n}`)
const index_of = (n: number) => index_key(n)

// Four hundred cards, three in four of them winter's; every tenth is a winter group of two.
function snapshot(pages: boolean): RoomSnapshot {
  const records: TLRecord[] = [
    DocumentRecordType.create({
      id: TLDOCUMENT_ID,
      meta: pages ? {} : { view_controls: controls },
    }),
    PageRecordType.create({
      id: page_id,
      name: 'Seasons',
      index: 'a1' as IndexKey,
    }),
  ]

  for (let n = 0; n < cards_count; n++) {
    const meta = n % 4 === 0 ? {} : winter

    if (n % 10 === 1) {
      records.push(made(card(n), index_of(n), { meta, group: true }))
      records.push(made(createShapeId(`in-${n}-a`), 'a1', { parent: card(n) }))
      records.push(
        made(createShapeId(`in-${n}-b`), 'a2', {
          parent: card(n),
          meta: winter,
        }),
      )
    } else {
      records.push(made(card(n), index_of(n), { meta }))
    }
  }

  if (pages) {
    const id = PageRecordType.createId('newest')
    records.push(PageRecordType.create({ id, name: 'Spring', index: 'a2' as IndexKey }))
    const front = made(createShapeId('spring'), 'a1')
    records.push({ ...front, parentId: id })
  }

  const documents = records.map((state) => ({ state, lastChangedClock: 1 }))
  return {
    clock: 1,
    documentClock: 1,
    documents,
    schema: schema.serialize(),
    tombstones: {},
  }
}

type Wire = { readyState: number; send(data: string): void; close(): void }

class Page {
  readonly store = createTLStore({ schema })
  readonly whole = atom('whole', true)
  readonly turns: (() => void)[] = []
  readonly sent: { type?: string; lastServerClock?: number }[] = []
  readonly plain: ClientSocket
  readonly staged: StagedSocket
  readonly sync: TLSyncClient<TLRecord, TLStore>
  restarts = 0
  to_server: string[] = []
  to_client: string[] = []
  wire: Wire = { readyState: 3, send: () => {}, close: () => {} }
  session = 0

  constructor(readonly room: TLSocketRoom<TLRecord>) {
    this.plain = new ClientSocket(
      (message) => {
        this.sent.push(message)
        this.to_server.push(JSON.stringify(message))
      },
      () => {
        this.restarts += 1
      },
    )
    const later = (run: () => void) => {
      this.turns.push(run)
      return () => void this.turns.splice(this.turns.indexOf(run) >>> 0, 1)
    }
    this.staged = new StagedSocket(this.plain, later, this.whole)
    this.staged.watch((id) => this.store.has(id as TLRecord['id']))
    this.sync = new TLSyncClient<TLRecord, TLStore>({
      store: this.store,
      socket: this.staged,
      presence: atom('presence', null),
      didCancel: () => false,
      onLoad: () => {},
      onSyncError: (reason) => {
        throw new Error(`sync error: ${reason}`)
      },
    })
  }

  connect(): void {
    this.session += 1
    this.to_server = []
    this.to_client = []
    const queue = this.to_client

    // As the board does it: only this page's first connection asks for parts.
    const parts = this.session === 1
    this.wire = {
      readyState: 1,
      send: (data) => queue.push(...((parts ? opening_parts(data, 'newest') : null) ?? [data])),
      close: () => {},
    }
    this.room.handleSocketConnect({
      sessionId: `page-${this.session}`,
      socket: this.wire,
    })
    this.plain.status_set('online')
  }

  drop(): void {
    this.wire.readyState = 3
    this.room.handleSocketClose(`page-${this.session}`)
    this.plain.status_set('offline')
  }

  // One batch's turn, as the page gives one between frames.
  turn(): boolean {
    const run = this.turns.shift()
    run?.()
    return run !== undefined
  }

  shapes(): TLShape[] {
    return this.store.allRecords().filter((r): r is TLShape => r.typeName === 'shape')
  }
}

class World {
  readonly time = new VirtualTime()
  readonly uninstall = globals_install(this.time, new Prng(9))
  readonly room: TLSocketRoom<TLRecord>
  readonly page: Page

  constructor(pages = false) {
    this.room = new TLSocketRoom<TLRecord>({ schema, initialSnapshot: snapshot(pages) })
    this.page = new Page(this.room)
  }

  settle(): void {
    for (let steps = 0; steps < 2000; steps++) {
      const up = this.page.to_server.shift()
      const down = this.page.wire.readyState === 1 ? this.page.to_client.shift() : undefined

      if (up !== undefined) this.room.handleSocketMessage(`page-${this.page.session}`, up)

      if (down !== undefined) this.page.plain.message_deliver(JSON.parse(down) as object)

      if (up === undefined && down === undefined && !this.time.run_next(this.time.now_ms() + 20)) {
        return
      }
    }

    throw new Error('the network did not settle')
  }

  documents(): TLRecord[] {
    const records = this.room.getCurrentSnapshot().documents.map((d) => d.state as TLRecord)
    return records.sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  // The page holds every shape of a group it holds any of, and nothing the board lacks.
  check(): void {
    const board = new Map(this.documents().map((record) => [record.id as string, record]))

    for (const record of board.values()) {
      const parent = (record as TLShape).parentId

      if (record.typeName !== 'shape' || parent.startsWith('page:')) continue

      expect(this.page.store.has(record.id)).toBe(this.page.store.has(parent))
    }

    for (const shape of this.page.shapes()) {
      expect(board.has(shape.id) || shape.id === drawn).toBe(true)
    }
  }

  page_documents(): TLRecord[] {
    const kinds = this.page.store.scopedTypes.document
    const records = this.page.store.allRecords().filter((r) => kinds.has(r.typeName))
    return records.sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  // Turns until the drawing is whole, checking the page at every one.
  finish(): number {
    let turns = 0

    while (!this.page.whole.get()) {
      expect(this.page.turn()).toBe(true)
      this.settle()
      this.check()
      expect((turns += 1)).toBeLessThan(200)
    }

    return turns
  }
}

const drawn = createShapeId('drawn')
const worlds: World[] = []

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.page.sync.close()
    world.room.close()
    world.uninstall()
  }
})

function opened(pages = false): World {
  const world = new World(pages)
  worlds.push(world)
  world.page.connect()
  world.settle()
  const shown = world.page.shapes().length

  // The page's turns to mount and paint: nothing more arrives in them.
  for (let turn = 0; turn < turns_before_rest; turn++) {
    expect(world.page.turn()).toBe(true)
    world.settle()
  }

  expect(world.page.shapes().length).toBe(shown)
  return world
}

test('a board opens on its view at rest, takes the rest in turns, and writes nothing', () => {
  const world = opened()
  const before = JSON.stringify(world.room.getCurrentSnapshot())
  const total = world.documents().filter((record) => record.typeName === 'shape').length
  const first = world.page.shapes()

  // Every card of the view at rest, the whole of each winter group with a child it shows,
  // and the two ends of the page's stack: a fraction of the drawing.
  expect(world.page.whole.get()).toBe(false)
  expect(first.filter((shape) => shape.meta.view === undefined).length).toBe(100 + 40)
  expect(first.some((shape) => shape.id === card(cards_count - 1))).toBe(true)
  expect(first.length).toBeLessThan(total / 2)
  world.check()
  const turns = world.finish()
  expect(turns).toBeGreaterThan(Math.floor((total - first.length) / (stage_batch_records + 8)))
  expect(world.page_documents()).toEqual(world.documents())
  expect(JSON.stringify(world.room.getCurrentSnapshot())).toBe(before)
  expect(world.page.turns).toHaveLength(0)
})

test('what the board changes while batches wait is told after them, in order', async () => {
  const world = opened()
  expect(world.page.turn()).toBe(true)
  world.settle()
  const absent = world
    .documents()
    .filter((record) => record.typeName === 'shape' && !world.page.store.has(record.id))
    .map((record) => record.id as TLShapeId)
  const [waiting, group, removed] = absent as [TLShapeId, TLShapeId, TLShapeId]
  expect(absent.length).toBeGreaterThan(100)

  // The board moves a card the page does not have yet, removes another, and adds one to a
  // group still on its way.
  await world.room.updateStore((store) => {
    store.put({ ...(store.get(waiting) as TLShape), x: 77 })
    store.delete(removed)
    store.put(made(createShapeId('late'), 'a5', { parent: group }))
  })
  world.settle()
  world.check()
  expect((world.page.store.get(waiting) as TLShape).x).toBe(77)
  expect(world.page.store.has(createShapeId('late'))).toBe(true)
  expect(world.page.store.has(removed)).toBe(false)
  world.finish()
  expect(world.page_documents()).toEqual(world.documents())
})

test('a stroke drawn while batches wait lies above everything, and they keep coming', () => {
  const world = opened()
  expect(world.page.turn()).toBe(true)
  const top = world.page.shapes().filter((shape) => shape.parentId === page_id)
  const highest = top
    .map((shape) => shape.index)
    .sort()
    .at(-1)!
  world.page.store.put([made(drawn, `${highest}V`)])
  world.settle()
  expect(world.page.whole.get()).toBe(false)
  expect(world.room.getRecord(drawn)).toBeDefined()
  world.finish()
  expect(world.page_documents()).toEqual(world.documents())
  const on_page = world.documents().filter((r) => (r as TLShape).parentId === page_id)
  const indexes = on_page.map((r) => (r as TLShape).index).sort()
  expect(indexes.at(-1)).toBe(`${highest}V` as IndexKey)
})

test('a page that lost the board part way asks for the whole drawing again', () => {
  const world = opened()
  const { page } = world
  expect(page.turn()).toBe(true)
  world.settle()
  const held = page.shapes().length
  page.drop()
  expect(page.turns).toHaveLength(0)
  page.connect()
  const asked = page.sent.filter((message) => message.type === 'connect').at(-1)!
  expect(asked.lastServerClock).toBe(clock_unreached)
  world.settle()

  // It is sent whole: a page that held a drawing is not given another in parts.
  expect(page.whole.get()).toBe(true)
  expect(page.shapes().length).toBeGreaterThan(held)
  expect(page.turns).toHaveLength(0)
  expect(world.page_documents()).toEqual(world.documents())

  // Whole, it reconnects as any page does: from the clock it last saw.
  page.drop()
  page.connect()
  const again = page.sent.filter((message) => message.type === 'connect').at(-1)!
  expect(again.lastServerClock).toBeLessThan(clock_unreached)
  world.settle()
  expect(page.whole.get()).toBe(true)
  expect(world.page_documents()).toEqual(world.documents())
})

test('erasing a group while batches wait leaves none of it on the board', () => {
  const world = opened()
  const { page } = world
  const group = page.shapes().find((shape) => shape.type === 'group')!
  const inside = world.documents().filter((record) => (record as TLShape).parentId === group.id)
  expect(inside).toHaveLength(2)

  // What the eraser removes: the group and every child the page holds, which is all of them.
  const held = page.shapes().filter((shape) => shape.parentId === group.id)
  page.store.remove([group.id, ...held.map((shape) => shape.id)])
  world.settle()
  world.finish()
  expect(world.page_documents()).toEqual(world.documents())
  const left = world.documents().filter((record) => (record as TLShape).parentId === group.id)
  expect(left).toHaveLength(0)
})

test('what a page erased while away stays erased when the board has restarted', () => {
  const world = opened()
  const { page } = world
  world.finish()
  const gone = world.documents().find((record) => (record as TLShape).meta?.view !== undefined)!
  page.drop()
  page.store.remove([gone.id])

  // A board that restarted answers every page with its whole drawing.
  page.connect()
  page.sent.filter((message) => message.type === 'connect').at(-1)!.lastServerClock = -1
  page.to_server = page.sent.slice(-1).map((message) => JSON.stringify(message))
  world.settle()
  expect(page.whole.get()).toBe(true)
  expect(world.room.getRecord(gone.id)).toBeUndefined()
  expect(world.page_documents()).toEqual(world.documents())
})

test('an answer to a ping does not hurry waiting batches', () => {
  const world = opened()
  const held = world.page.shapes().length
  world.page.plain.message_deliver({ type: 'pong' })
  world.settle()
  expect(world.page.shapes().length).toBe(held)
  expect(world.page.whole.get()).toBe(false)
  world.finish()
})

test('another view is shown only once everything waiting is in', () => {
  const world = opened()
  world.page.staged.finish()
  world.settle()
  expect(world.page_documents()).toEqual(world.documents())
  expect(world.page.whole.get()).toBe(false)
  expect(world.page.turn()).toBe(true)
  expect(world.page.whole.get()).toBe(true)
  world.page.staged.finish()
  expect(world.page.turns).toHaveLength(0)
})

test('a last batch that never shows in the store has the page ask again', () => {
  const world = opened()
  world.page.staged.watch(() => false)

  for (let turn = 0; turn < 700 && world.page.restarts === 0; turn++) world.page.turn()

  expect(world.page.restarts).toBe(1)
  expect(world.page.whole.get()).toBe(false)
})

test('only another page’s cursor and a plain answer to an edit pass waiting batches', () => {
  const cursor = {
    type: 'patch',
    diff: { 'instance_presence:a': ['put', {}] },
    serverClock: 4,
  }
  const shape = {
    type: 'patch',
    diff: { 'shape:a': ['patch', {}] },
    serverClock: 4,
  }
  const answer = (action: unknown) => ({
    type: 'push_result',
    clientClock: 1,
    action,
  })
  expect(
    message_aside({
      type: 'data',
      data: [cursor, answer('commit'), answer('discard')],
    }),
  ).toBe(true)
  expect(message_aside(cursor)).toBe(true)
  expect(message_aside({ type: 'data', data: [cursor, shape] })).toBe(false)
  expect(message_aside({ type: 'data', data: [answer({ rebaseWithDiff: {} })] })).toBe(false)
  expect(message_aside({ type: 'data', data: 'x' })).toBe(false)
  expect(message_aside({ type: 'patch', diff: null })).toBe(false)
  expect(message_aside({ type: 'custom', data: {} })).toBe(false)
  expect(message_aside({ type: 'pong' })).toBe(true)
})

// Exercise the same transitions with a hidden view and with off-page groups. The client's
// actual store, including every binding and child, must equal the room after every cut.
for (const pages of [false, true]) {
  const name = pages ? 'other pages' : 'other views'
  for (const cut of ['before', 'between', 'flushed', 'confirmed']) {
    test(name + ' survive a disconnect ' + cut, () => {
      const world = opened(pages)
      const { page } = world
      expect(page.staged.front).toBe(pages ? 'page:newest' : null)
      if (pages) expect(page.store.has(createShapeId('spring'))).toBe(true)
      if (cut !== 'before') {
        page.turn()
        world.settle()
        world.check()
      }
      if (cut === 'flushed') page.staged.finish()
      if (cut === 'confirmed') world.finish()
      const partial = !page.whole.get()
      page.drop()
      page.connect()
      const request = page.sent.filter((message) => message.type === 'connect').at(-1)!
      expect(request.lastServerClock === clock_unreached).toBe(partial)
      world.settle()
      world.finish()
      expect(world.page_documents()).toEqual(world.documents())
    })
  }
}

// A page header and its stack ends can arrive before its middle. Every entry to another
// page (a remote turn, chat target or camera fit) must see a complete store.

for (const leave of [true, false]) {
  test('opening turn ' + (leave ? 'is cancelled' : 'waits for the store'), async () => {
    const world = opened(true)
    const page = world.page
    loadings.set(page.store, {
      whole: page.whole,
      front: () => page.staged.front,
      finish: () => page.staged.finish(),
    })
    const visits: boolean[] = []
    const cancel = after_arrival(page.store, () => visits.push(page.whole.get()))
    expect(visits).toEqual([])
    if (leave) cancel()
    world.settle()
    world.finish()
    await Promise.resolve()
    expect(visits).toEqual(leave ? [] : [true])
    cancel()
    expect(world.page_documents()).toEqual(world.documents())
  })
}

test('a repeated batch cannot stand in for the missing page records', () => {
  const world = new World(true)
  worlds.push(world)
  const { page } = world
  page.connect()
  const send = page.wire.send
  page.wire.send = (data) => {
    send(data)
    if (page.to_client.length < 3) return
    const parts = page.to_client.map(value => JSON.parse(value))
    const first = parts.findIndex(item => item.type === 'custom' && item.data.part === 0)
    if (first < 0 || !parts[first + 1]) return
    page.to_client[first + 1] = page.to_client[first]!
  }
  world.settle()
  expect(page.restarts).toBe(1)
  expect(page.whole.get()).toBe(false)
  expect(page.turns).toHaveLength(0)
  page.drop()
  page.connect()
  world.settle()
  expect(page.whole.get()).toBe(true)
  expect(world.page_documents()).toEqual(world.documents())
})

for (const outcome of ['close', 'throw', 'applied', 'offline']) {
  test('an unsplit opening is reusable only after application, listener ' + outcome, () => {
    const saved = new SavedOpenings()
    const url = new URL('wss://paired/sync?session=a&storeId=x&parts=1')
    const join = new SyncJoin(url, {}, 9)
    const inner = new ClientSocket(() => {}, () => {})
    const socket = new StagedSocket(inner, () => () => {}, { set() {} }, join)
    expect(join_take(url, saved)).not.toBeNull()
    inner.status_set('online')
    socket.sendMessage({
      type: 'connect', connectRequestId: 'native', schema: {},
      protocolVersion: 9, lastServerClock: -1,
    })
    let token = ''
    socket.onReceiveMessage(() => {
      token = new Resume(saved, 'a').token
      if (outcome === 'close') socket.close()
      if (outcome === 'offline') inner.status_set('offline')
      if (outcome === 'throw') throw new Error('Rejected by store')
    })
    const deliver = () => inner.message_deliver({
      type: 'connect', connectRequestId: 'yink-open', hydrationType: 'wipe_all',
      serverClock: 1, diff: {}, remember: 'f'.repeat(64),
    })
    if (outcome === 'throw') expect(deliver).toThrow('Rejected by store')
    else deliver()
    expect(token).toBe('new')
    expect(new Resume(saved, 'a').token).toBe(outcome === 'applied' ? 'f'.repeat(64) : 'new')
    socket.close()
  })
}

for (const during of ['opening', 'batch']) {
  for (const outcome of ['close', 'offline', 'restart']) {
    test('cancel ' + outcome + ' in ' + during + ' leaves no queued frames', () => {
      const turns = new Set<() => void>()
      const inner = new ClientSocket(() => {}, () => {})
      const staged = new StagedSocket(inner, (run) => {
        turns.add(run)
        return () => { turns.delete(run) }
      }, { set() {} })
      staged.watch(() => true)
      inner.status_set('online')
      staged.onReceiveMessage((one) => {
        const open = (one as { type: string }).type === 'connect'
        if ((during === 'opening') !== open) return
        if (outcome === 'offline') inner.status_set('offline')
        else if (outcome === 'close') staged.close()
        else staged.restart()
      })
      inner.message_deliver({
        type: 'connect', hydrationType: 'wipe_all', serverClock: 1, parts: 1, diff: {},
      })
      if (during === 'batch') {
        inner.message_deliver({ type: 'custom', data: { part: 0, diff: { id: ['put', {}] } } })
        for (let i = 0; i <= turns_before_rest; i++) {
          const run = turns.values().next().value!
          turns.delete(run)
          run()
        }
      }
      expect(turns.size).toBe(0)
    })
  }
}

test('a hurried staged opening stays connected while batches arrive, and restarts on stall', () => {
  for (const stalled of [false, true]) {
    let restarts = 0
    const whole = atom('board whole', true)
    const turns: (() => void)[] = []
    const inner = new ClientSocket(
      () => {},
      () => {
        restarts += 1
        inner.status_set('offline')
        inner.status_set('online')
      },
    )
    const staged = new StagedSocket(
      inner,
      (run) => {
        turns.push(run)
        return () => {
          const at = turns.indexOf(run)
          if (at >= 0) turns.splice(at, 1)
        }
      },
      whole,
    )
    staged.watch(() => true)
    inner.status_set('online')
    inner.message_deliver({ type: 'connect', hydrationType: 'wipe_all', serverClock: 1, parts: 10 })
    staged.finish()
    expect(whole.get()).toBe(false)

    const limit = stalled ? 2 : 10
    for (let turn = 1; turn <= 1010; turn += 1) {
      if (turn % 100 === 0) {
        const part = turn / 100 - 1
        if (part < limit) {
          inner.message_deliver({
            type: 'custom',
            data: { part, diff: { [`shape:s${part}`]: ['put', {}] } },
          })
        }
      }
      turns.shift()?.()
    }

    expect(restarts).toBe(stalled ? 1 : 0)
    expect(whole.get()).toBe(!stalled)
    staged.close()
  }
})

test('a page that cannot take the whole drawing asks for it again', async () => {
  const world = opened()
  const { page } = world
  world.finish()
  page.drop()
  const refused = createShapeId('refused')
  let thrown = false
  page.store.sideEffects.registerBeforeCreateHandler('shape', (shape, source) => {
    if (thrown || source !== 'remote' || shape.id !== refused) return shape
    thrown = true
    throw new Error('this build will not take that shape')
  })
  await world.room.updateStore((store) => store.put(made(refused, index_of(cards_count))))
  page.connect()
  const asked = page.sent.filter((message) => message.type === 'connect').at(-1)!
  asked.lastServerClock = -1
  page.to_server = page.sent.slice(-1).map((message) => JSON.stringify(message))
  try {
    world.settle()
  } catch {
  }
  expect(page.restarts).toBeGreaterThan(0)
  page.drop()
  page.connect()
  world.settle()
  expect(world.page_documents()).toEqual(world.documents())
})

test('a staged opening with no mounted store still restarts on its own', () => {
  for (const late of [false, true]) {
    let restarts = 0
    const turns: (() => void)[] = []
    const whole = atom('board whole', true)
    const inner = new ClientSocket(
      () => {},
      () => {
        restarts += 1
      },
    )
    const staged = new StagedSocket(
      inner,
      (run) => {
        turns.push(run)
        return () => {
          const at = turns.indexOf(run)
          if (at >= 0) turns.splice(at, 1)
        }
      },
      whole,
    )
    inner.status_set('online')
    const parts = late ? 1 : 2
    inner.message_deliver({ type: 'connect', hydrationType: 'wipe_all', serverClock: 1, parts })
    inner.message_deliver({
      type: 'custom',
      data: { part: 0, diff: { 'shape:a': ['put', { id: 'shape:a' }] } },
    })
    for (let turn = 1; turn <= 700; turn += 1) {
      if (late && turn === 100) staged.watch(() => true)
      turns.shift()?.()
    }
    expect(restarts).toBe(late ? 0 : 1)
    expect(whole.get()).toBe(late)
    staged.close()
  }
})
