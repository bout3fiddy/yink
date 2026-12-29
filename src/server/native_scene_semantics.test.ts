import { afterEach, expect, test } from 'bun:test'
import { TLSocketRoom, TLSyncClient, type RoomSnapshot } from '@tldraw/sync-core'
import {
  atom,
  createBindingId,
  createShapeId,
  createTLSchema,
  createTLStore,
  DocumentRecordType,
  HistoryManager,
  PageRecordType,
  TLDOCUMENT_ID,
  toRichText,
  type IndexKey,
  type TLArrowBinding,
  type TLArrowShape,
  type TLGeoShape,
  type TLGroupShape,
  type TLRecord,
  type TLShape,
  type TLShapeId,
  type TLStore,
} from 'tldraw'
import { assert } from '../shared/assert'
import { Prng } from '../simulation/prng'
import { ClientSocket } from '../simulation/simulated_client'
import { globals_install, VirtualTime } from '../simulation/virtual_time'

const schema = createTLSchema()
const page_id = PageRecordType.createId('native')

const network_steps_max = 1_000
const devices_count_max = 4

const settle_window_ms = 20
const scene_seed = 4_203

const sync_protocol_version = 8

const record_op_put = 'put'

type ServerSocket = { readyState: number; send(data: string): void; close(): void }
type Usable = { ensureStoreIsUsable(): void }

class Device {
  readonly store: TLStore
  readonly history: HistoryManager<TLRecord>
  readonly socket: ClientSocket
  readonly sync: TLSyncClient<TLRecord, TLStore>
  readonly to_server: string[] = []
  readonly to_client: string[] = []
  readonly server_socket: ServerSocket
  readonly sync_errors: string[] = []

  constructor(
    readonly name: string,
    readonly readonly_session: boolean,
  ) {
    this.store = createTLStore({ schema })
    this.history = new HistoryManager<TLRecord>({ store: this.store })
    this.server_socket = {
      readyState: 1,
      send: (data) => this.to_client.push(data),
      close: () => {
        this.server_socket.readyState = 3
      },
    }
    this.socket = new ClientSocket(
      (message) => this.to_server.push(JSON.stringify(message)),
      () => {},
    )
    this.sync = new TLSyncClient<TLRecord, TLStore>({
      store: this.store,
      socket: this.socket,
      presence: atom('presence', null),
      didCancel: () => false,
      onLoad: () => {},
      onSyncError: (reason) => {
        this.sync_errors.push(String(reason))
      },
      onAfterConnect: () => (this.store as unknown as Usable).ensureStoreIsUsable(),
    })
  }

  shape<T extends TLShape>(id: TLShapeId): T {
    const shape = this.store.get(id)
    assert(shape !== undefined, `${this.name} holds ${id}`)
    return shape as T
  }

  gesture(name: string, change: () => void): void {

    const history = this.history as unknown as { _mark(id: string): void }
    history._mark(name)
    change()
  }
}

class Scene {
  readonly time = new VirtualTime()
  readonly globals_uninstall: () => void
  readonly room: TLSocketRoom<TLRecord>
  readonly devices: Device[] = []
  data_changes_count = 0

  constructor() {

    this.globals_uninstall = globals_install(this.time, new Prng(scene_seed))
    this.room = new TLSocketRoom<TLRecord>({
      schema,
      initialSnapshot: snapshot_seeded(),
      onDataChange: () => {
        this.data_changes_count += 1
      },
    })
  }

  connect(name: string, readonly_session: boolean): Device {
    assert(this.devices.length < devices_count_max, 'devices are bounded')
    const device = new Device(name, readonly_session)
    this.devices.push(device)
    this.room.handleSocketConnect({
      sessionId: name,
      socket: device.server_socket,
      isReadonly: readonly_session,
    })
    device.socket.status_set('online')
    this.network_settle()
    assert(device.store.get(page_id) !== undefined, 'a connected device has the scene page')

    device.history.clear()
    assert(device.history.getNumUndos() === 0, 'a mounted device starts with no history')
    return device
  }

  network_settle(): number {
    let steps = 0

    while (steps < network_steps_max) {
      const steps_before = steps

      for (const device of this.devices) {
        const up = device.to_server.shift()

        if (up !== undefined) {
          this.room.handleSocketMessage(device.name, up)
          steps += 1
        }

        const down = device.to_client.shift()

        if (down !== undefined && device.server_socket.readyState === 1) {
          device.socket.message_deliver(JSON.parse(down) as object)
          steps += 1
        }
      }

      if (steps === steps_before) {
        if (!this.time.run_next(this.time.now_ms() + settle_window_ms)) return steps

        steps += 1
      }
    }

    throw new Error('the network did not settle within its step bound')
  }

  changed_clock(id: string): number | null {
    const document = this.room
      .getCurrentSnapshot()
      .documents.find((candidate) => candidate.state.id === id)
    return document === undefined ? null : document.lastChangedClock
  }

  record<T extends TLRecord>(id: string): T | null {
    const record = this.room.getRecord(id)
    return record === undefined ? null : (record as T)
  }

  close(): void {
    for (const device of this.devices) device.sync.close()

    this.room.close()
    this.globals_uninstall()
  }
}

const scenes_open: Scene[] = []

afterEach(() => {
  for (const scene of scenes_open.splice(0)) scene.close()
})

function scene_open(): Scene {
  const scene = new Scene()
  scenes_open.push(scene)
  return scene
}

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

type GeoOptions = { x?: number; index?: string; color?: TLGeoShape['props']['color'] }

function geo(id: TLShapeId, options: GeoOptions = {}, meta: TLShape['meta'] = {}): TLGeoShape {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x: options.x ?? 0,
    y: 0,
    rotation: 0,
    index: (options.index ?? 'a1') as IndexKey,
    parentId: page_id,
    isLocked: false,
    opacity: 1,
    meta,
    props: {
      w: 100,
      h: 100,
      geo: 'rectangle',
      dash: 'draw',
      growY: 0,
      flipX: false,
      flipY: false,
      url: '',
      scale: 1,
      color: options.color ?? 'black',
      labelColor: 'black',
      fill: 'none',
      size: 'm',
      font: 'draw',
      align: 'middle',
      verticalAlign: 'middle',
      richText: toRichText(''),
    },
  }
}

function paint_order(store: TLStore): string[] {
  return store
    .allRecords()
    .filter((record): record is TLShape => record.typeName === 'shape')
    .filter((shape) => shape.parentId === page_id)
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0))
    .map((shape) => shape.id)
}

const agent_id = createShapeId('agent-box')
const user_id = createShapeId('user-box')

test('an agent record inserted through updateStore reaches both devices natively', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const mac = scene.connect('mac', true)
  const clock_before = scene.room.getCurrentDocumentClock()

  await scene.room.updateStore((store) => {
    store.put(geo(agent_id, { x: 10 }, { agent: 'claimed by meta only' }))
  })
  scene.network_settle()

  const clock_after = scene.room.getCurrentDocumentClock()
  expect(clock_after).toBe(clock_before + 1)
  expect(scene.changed_clock(agent_id)).toBe(clock_after)
  expect(scene.data_changes_count).toBe(1)
  expect(ipad.shape<TLGeoShape>(agent_id)).toEqual(scene.record<TLGeoShape>(agent_id)!)
  expect(mac.shape<TLGeoShape>(agent_id)).toEqual(scene.record<TLGeoShape>(agent_id)!)

  expect(ipad.history.getNumUndos()).toBe(0)
  ipad.history.undo()
  scene.network_settle()
  expect(scene.record(agent_id)).toEqual(ipad.shape(agent_id))
  expect(scene.room.getCurrentDocumentClock()).toBe(clock_after)
})

test('the iPad edits an agent shape in place, and the stage sees the same id move', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const mac = scene.connect('mac', true)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 })))
  scene.network_settle()
  const inserted_clock = scene.changed_clock(agent_id)!

  ipad.gesture('move', () => ipad.store.put([{ ...ipad.shape<TLGeoShape>(agent_id), x: 300 }]))
  scene.network_settle()

  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(300)
  expect(mac.shape<TLGeoShape>(agent_id).x).toBe(300)
  expect(
    scene.room.getCurrentSnapshot().documents.filter((d) => d.state.typeName === 'shape'),
  ).toHaveLength(1)
  expect(scene.changed_clock(agent_id)!).toBeGreaterThan(inserted_clock)
  expect(ipad.sync_errors).toEqual([])
})

test('per-object stacking holds in both orderings, whoever reorders', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const mac = scene.connect('mac', true)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { index: 'a2' })))
  scene.network_settle()

  ipad.gesture('draw', () => ipad.store.put([geo(user_id, { index: 'a1' })]))
  scene.network_settle()
  expect(paint_order(mac.store)).toEqual([user_id, agent_id])

  const agent_clock = scene.changed_clock(agent_id)
  ipad.gesture('front', () => ipad.store.put([{ ...ipad.shape(user_id), index: 'a3' as IndexKey }]))
  scene.network_settle()
  expect(paint_order(mac.store)).toEqual([agent_id, user_id])
  expect(scene.changed_clock(agent_id)).toBe(agent_clock)

  await scene.room.updateStore((store) => {
    store.put({ ...(store.get(agent_id) as TLGeoShape), index: 'a4' as IndexKey })
  })
  scene.network_settle()
  expect(paint_order(ipad.store)).toEqual([user_id, agent_id])
  expect(paint_order(mac.store)).toEqual([user_id, agent_id])
})

test('the stage session is refused at the server and its local edit is rolled back', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const mac = scene.connect('mac', true)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 })))
  scene.network_settle()
  const clock_before = scene.room.getCurrentDocumentClock()
  const changes_before = scene.data_changes_count

  mac.store.put([{ ...mac.shape<TLGeoShape>(agent_id), x: 999 }])
  mac.store.put([geo(user_id, { x: 50 })])
  expect(mac.shape<TLGeoShape>(agent_id).x).toBe(999)
  scene.network_settle()

  expect(scene.room.getCurrentDocumentClock()).toBe(clock_before)
  expect(scene.data_changes_count).toBe(changes_before)
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(10)
  expect(scene.record(user_id)).toBeNull()
  expect(ipad.store.get(user_id)).toBeUndefined()

  expect(mac.shape<TLGeoShape>(agent_id).x).toBe(10)
  expect(mac.store.get(user_id)).toBeUndefined()
  expect(mac.sync_errors).toEqual([])
})

test('the iPad undoes and redoes its own move without touching the agent insert', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  scene.connect('mac', true)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 })))
  scene.network_settle()

  ipad.gesture('move', () => ipad.store.put([{ ...ipad.shape<TLGeoShape>(agent_id), x: 300 }]))
  scene.network_settle()
  expect(ipad.history.getNumUndos()).toBeGreaterThan(0)

  ipad.history.undo()
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(10)
  expect(ipad.history.getNumRedos()).toBeGreaterThan(0)

  ipad.history.redo()
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(300)

  ipad.history.undo()
  ipad.history.undo()
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)).not.toBeNull()
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(10)
})

type Color = TLGeoShape['props']['color']

function recolored(shape: TLGeoShape, color: Color): TLGeoShape {
  return { ...shape, props: { ...shape.props, color } }
}

test('undo after an interleaved agent edit reverts that edit on the same record', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const mac = scene.connect('mac', true)
  await scene.room.updateStore((store) => {
    store.put(geo(agent_id, { x: 10 }))
    store.put(geo(user_id, { x: 600, index: 'a2' }))
  })
  scene.network_settle()

  ipad.gesture('move', () => ipad.store.put([{ ...ipad.shape<TLGeoShape>(agent_id), x: 300 }]))
  scene.network_settle()
  await scene.room.updateStore((store) => {
    store.put(recolored(store.get(agent_id) as TLGeoShape, 'red'))
    store.put(recolored(store.get(user_id) as TLGeoShape, 'blue'))
  })
  scene.network_settle()
  expect(ipad.shape<TLGeoShape>(agent_id).props.color).toBe('red')

  ipad.history.undo()
  scene.network_settle()
  const undone = scene.record<TLGeoShape>(agent_id)!
  expect(undone.x).toBe(10)
  expect(undone.props.color).toBe('black')
  expect(scene.record<TLGeoShape>(user_id)!.props.color).toBe('blue')
  expect(mac.shape<TLGeoShape>(agent_id)).toEqual(undone)

  ipad.history.redo()
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(300)
  expect(scene.record<TLGeoShape>(agent_id)!.props.color).toBe('black')
  expect(ipad.sync_errors).toEqual([])
})

test('overlapping edits merge by field and the last arrival wins a field', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  scene.connect('mac', true)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 })))
  scene.network_settle()

  ipad.gesture('move', () => ipad.store.put([{ ...ipad.shape<TLGeoShape>(agent_id), x: 300 }]))
  expect(ipad.to_server.length).toBeGreaterThan(0)
  await scene.room.updateStore((store) => {
    store.put({ ...recolored(store.get(agent_id) as TLGeoShape, 'red'), x: 500 })
  })
  const agent_clock = scene.changed_clock(agent_id)!
  scene.network_settle()

  const merged = scene.record<TLGeoShape>(agent_id)!
  expect(merged.x).toBe(300)
  expect(merged.props.color).toBe('red')
  expect(ipad.shape<TLGeoShape>(agent_id)).toEqual(merged)
  expect(scene.changed_clock(agent_id)!).toBeGreaterThan(agent_clock)

  ipad.history.undo()
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(10)
})

test('an updateStore batch applies at one clock, or not at all', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const second_id = createShapeId('agent-second')

  await scene.room.updateStore((store) => {
    store.put(geo(agent_id, { x: 10 }))
    store.put(geo(second_id, { x: 20, index: 'a2' }))
  })
  scene.network_settle()
  expect(scene.changed_clock(agent_id)).toBe(scene.changed_clock(second_id))
  expect(scene.data_changes_count).toBe(1)

  const clock_before = scene.room.getCurrentDocumentClock()
  const invalid = { ...geo(user_id), props: { ...geo(user_id).props, color: 'plaid' } }
  const batch = scene.room.updateStore((store) => {
    store.put({ ...(store.get(agent_id) as TLGeoShape), x: 999 })
    store.put(invalid as unknown as TLGeoShape)
  })
  await expect(batch).rejects.toThrow('props.color')
  scene.network_settle()

  expect(scene.room.getCurrentDocumentClock()).toBe(clock_before)
  expect(scene.data_changes_count).toBe(1)
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(10)
  expect(scene.record(user_id)).toBeNull()
  expect(ipad.shape<TLGeoShape>(agent_id).x).toBe(10)
})

test('overlapping or awaiting updateStore calls lose writes that land in between', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 })))
  scene.network_settle()

  await Promise.all([
    scene.room.updateStore((store) => {
      store.put({ ...(store.get(agent_id) as TLGeoShape), x: 500 })
    }),
    scene.room.updateStore((store) => {
      store.put(recolored(store.get(agent_id) as TLGeoShape, 'red'))
    }),
  ])
  expect(scene.record<TLGeoShape>(agent_id)!.props.color).toBe('red')
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(10)

  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const writing = scene.room.updateStore(async (store) => {
    const read = store.get(agent_id) as TLGeoShape
    await gate
    store.put({ ...read, x: 700 })
  })
  scene.network_settle()
  ipad.gesture('recolor', () => ipad.store.put([recolored(ipad.shape(agent_id), 'green')]))
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.props.color).toBe('green')

  release()
  await writing
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(700)
  expect(scene.record<TLGeoShape>(agent_id)!.props.color).toBe('red')
  expect(ipad.shape<TLGeoShape>(agent_id).props.color).toBe('red')
})

type GuardOutcome = 'written' | 'conflict' | 'missing'

async function agent_update_guarded(
  scene: Scene,
  id: TLShapeId,
  read_clock: number,
  change: (shape: TLGeoShape) => TLGeoShape,
): Promise<GuardOutcome> {
  const changed_clock = scene.changed_clock(id)

  if (changed_clock === null) return 'missing'

  if (changed_clock > read_clock) return 'conflict'

  let outcome: GuardOutcome = 'missing'
  await scene.room.updateStore((store) => {
    const current = store.get(id) as TLGeoShape | null

    if (current === null) return

    store.put(change(current))
    outcome = 'written'
  })
  return outcome
}

test('client-writable meta is forgeable; the room clock still detects the change', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  const mac = scene.connect('mac', true)
  const agent_meta = { origin: 'agent', agent_revision: 7 }
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 }, agent_meta)))
  scene.network_settle()
  const read_clock = scene.room.getCurrentDocumentClock()

  ipad.gesture('move', () => ipad.store.put([{ ...ipad.shape<TLGeoShape>(agent_id), x: 300 }]))
  ipad.gesture('forge', () => ipad.store.put([geo(user_id, { index: 'a2' }, agent_meta)]))
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.meta).toEqual(agent_meta)
  expect(scene.record<TLGeoShape>(user_id)!.meta).toEqual(agent_meta)
  expect(mac.shape<TLGeoShape>(user_id).meta).toEqual(agent_meta)

  const outcome = await agent_update_guarded(scene, agent_id, read_clock, (shape) => ({
    ...shape,
    x: 50,
  }))
  expect(outcome).toBe('conflict')
  expect(scene.record<TLGeoShape>(agent_id)!.x).toBe(300)

  const fresh_clock = scene.room.getCurrentDocumentClock()
  const absent_id = createShapeId('absent')
  expect(await agent_update_guarded(scene, absent_id, fresh_clock, (shape) => shape)).toBe(
    'missing',
  )
  const written = await agent_update_guarded(scene, agent_id, fresh_clock, (shape) => ({
    ...shape,
    x: 50,
  }))
  expect(written).toBe('written')
  scene.network_settle()
  expect(ipad.shape<TLGeoShape>(agent_id).x).toBe(50)
  expect(await agent_update_guarded(scene, user_id, 0, (shape) => shape)).toBe('conflict')
})

const arrow_id = createShapeId('user-arrow')
const binding_id = createBindingId('user-arrow-end')
const group_id = createShapeId('user-group')

function arrow(): TLArrowShape {
  return {
    ...geo(arrow_id, { x: 0, index: 'a3' }),
    type: 'arrow',
    props: {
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
    },
  }
}

function arrow_binding(to_id: TLShapeId): TLArrowBinding {
  return {
    id: binding_id,
    typeName: 'binding',
    type: 'arrow',
    fromId: arrow_id,
    toId: to_id,
    meta: {},
    props: {
      terminal: 'end',
      normalizedAnchor: { x: 0.5, y: 0.5 },
      isExact: false,
      isPrecise: false,
      snap: 'none',
    },
  }
}

test('server deletes and parents are not checked against bindings or groups', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 300 })))
  scene.network_settle()
  ipad.gesture('connect', () => ipad.store.put([arrow(), arrow_binding(agent_id)]))
  scene.network_settle()
  expect(scene.record<TLArrowBinding>(binding_id)!.toId).toBe(agent_id)

  await scene.room.updateStore((store) => store.delete(agent_id))
  scene.network_settle()
  expect(scene.record(agent_id)).toBeNull()
  expect(scene.record<TLArrowBinding>(binding_id)!.toId).toBe(agent_id)
  expect(ipad.store.get(binding_id)).toBeDefined()

  const clock_before = scene.room.getCurrentDocumentClock()
  await scene.room.updateStore((store) => {
    store.delete(binding_id)
    store.delete(arrow_id)
  })
  expect(scene.room.getCurrentDocumentClock()).toBe(clock_before + 1)
  expect(scene.record(binding_id)).toBeNull()

  const orphan = { ...geo(user_id, { index: 'a4' }), parentId: createShapeId('nowhere') }
  await scene.room.updateStore((store) => store.put(orphan))
  scene.network_settle()
  expect(scene.record<TLGeoShape>(user_id)!.parentId).toBe(createShapeId('nowhere'))
  expect(ipad.sync_errors).toEqual([])
})

test('a stale agent write undoes a user reparent unless guarded by the room clock', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 300 })))
  scene.network_settle()
  const read_clock = scene.room.getCurrentDocumentClock()
  const agent_copy = scene.record<TLGeoShape>(agent_id)!

  const group: TLGroupShape = { ...geo(group_id, { index: 'a5' }), type: 'group', props: {} }
  ipad.gesture('group', () => {
    ipad.store.put([group, { ...ipad.shape<TLGeoShape>(agent_id), parentId: group_id }])
  })
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.parentId).toBe(group_id)

  const refused = await agent_update_guarded(scene, agent_id, read_clock, () => ({
    ...agent_copy,
    x: 320,
  }))
  expect(refused).toBe('conflict')
  expect(scene.record<TLGeoShape>(agent_id)!.parentId).toBe(group_id)

  await scene.room.updateStore((store) => store.put({ ...agent_copy, x: 320 }))
  scene.network_settle()
  expect(scene.record<TLGeoShape>(agent_id)!.parentId).toBe(page_id)
  expect(ipad.shape<TLGeoShape>(agent_id).parentId).toBe(page_id)
})

test('reusing a deleted id lets an older undo overwrite the new shape', async () => {
  const scene = scene_open()
  const ipad = scene.connect('ipad', false)
  await scene.room.updateStore((store) => store.put(geo(agent_id, { x: 10 })))
  scene.network_settle()
  ipad.gesture('move', () => ipad.store.put([{ ...ipad.shape<TLGeoShape>(agent_id), x: 300 }]))
  scene.network_settle()

  await scene.room.updateStore((store) => store.delete(agent_id))
  const deleted_clock = scene.room.getCurrentDocumentClock()
  expect(scene.room.getCurrentSnapshot().tombstones?.[agent_id]).toBe(deleted_clock)
  await scene.room.updateStore((store) => {
    store.put(geo(agent_id, { x: 900, color: 'violet', index: 'a2' }))
  })
  scene.network_settle()
  const recreated_clock = scene.changed_clock(agent_id)!
  expect(recreated_clock).toBeGreaterThan(deleted_clock)
  expect(scene.room.getCurrentSnapshot().tombstones?.[agent_id]).toBeUndefined()

  ipad.history.undo()
  scene.network_settle()
  const overwritten = scene.record<TLGeoShape>(agent_id)!
  expect(overwritten.x).toBe(10)
  expect(overwritten.props.color).toBe('black')
  expect(overwritten.index).toBe('a1' as IndexKey)
  expect(scene.changed_clock(agent_id)!).toBeGreaterThan(recreated_clock)
})

type RawPush = { name: string; readonly_session: boolean; invalid: boolean; applies: boolean }

const raw_pushes: RawPush[] = [
  { name: 'editable-with-invalid', readonly_session: false, invalid: true, applies: false },
  { name: 'readonly-valid', readonly_session: true, invalid: false, applies: false },
  { name: 'editable-valid', readonly_session: false, invalid: false, applies: true },
]

test('a client push applies whole or not at all, and read-only pushes never apply', () => {
  const scene = scene_open()
  scene.connect('ipad', false)

  for (const push of raw_pushes) {
    const clock_before = scene.room.getCurrentDocumentClock()
    const sent: string[] = []
    const socket: ServerSocket = {
      readyState: 1,
      send: (data) => sent.push(data),
      close: () => {
        socket.readyState = 3
      },
    }
    scene.room.handleSocketConnect({
      sessionId: push.name,
      socket,
      isReadonly: push.readonly_session,
    })
    scene.room.handleSocketMessage(push.name, raw_connect_message())
    const protocol = `"protocolVersion":${sync_protocol_version}`
    expect(sent.some((message) => message.includes(protocol))).toBe(true)

    scene.room.handleSocketMessage(push.name, raw_push_message(push.invalid))
    scene.network_settle()

    expect(scene.record(user_id)).toBeNull()

    if (push.applies) {

      expect(scene.room.getCurrentDocumentClock()).toBeGreaterThan(clock_before)
      expect(scene.changed_clock(agent_id)).toBe(scene.room.getCurrentDocumentClock())
      expect(scene.record<TLGeoShape>(agent_id)!.meta).toEqual({ origin: 'agent' })
    } else {
      expect(scene.room.getCurrentDocumentClock()).toBe(clock_before)
      expect(scene.record(agent_id)).toBeNull()
    }

    if (push.readonly_session)
      expect(sent.some((message) => message.includes('discard'))).toBe(true)

    expect(socket.readyState).toBe(push.invalid ? 3 : 1)
  }
})

function raw_connect_message(): string {
  return JSON.stringify({
    type: 'connect',
    connectRequestId: 'raw-connect',
    lastServerClock: 0,
    protocolVersion: sync_protocol_version,
    schema: schema.serialize(),
  })
}

function raw_push_message(invalid: boolean): string {
  const valid = geo(agent_id, { x: 10 }, { origin: 'agent' })
  const diff: Record<string, unknown> = { [valid.id]: [record_op_put, valid] }

  if (invalid) {
    diff[user_id] = [record_op_put, { ...valid, id: user_id, props: { color: 'plaid' } }]
  }

  return JSON.stringify({ type: 'push', clientClock: 1, diff })
}
