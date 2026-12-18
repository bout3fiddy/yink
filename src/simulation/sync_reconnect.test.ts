import { expect, test } from 'bun:test'
import * as sync from '@tldraw/sync-core'
import { atom, createTLSchema, createTLStore, type TLRecord, type TLStore } from 'tldraw'
import { gzip_adapter } from '../client/gzip_socket'
import { StagedSocket } from '../client/staged_socket'
import { SyncJoin, join_take } from '../client/sync_join'
import { Board } from '../server/board'
import { Prng } from './prng'
import { ClientSocket } from './simulated_client'
import { SimulatedDisk } from './simulated_disk'
import { sketch_square } from './test_sketch'
import { globals_install, microtasks_drain, VirtualTime } from './virtual_time'

const schema = createTLSchema()
const stream = 'p'.repeat(21)
const address = new URL('wss://paired/sync?session=a&parts=1')
type Socket = sync.TLPersistentClientSocket & { _setNewSocket(ws: WebSocket): void }
type Adapter = new (get: () => Promise<string>) => Socket
const { ClientWebSocketAdapter } = sync as unknown as { ClientWebSocketAdapter: Adapter }
const Adapter = gzip_adapter(ClientWebSocketAdapter, true)

function open_board(time: VirtualTime) {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  return Board.open({ disk, time })
}

async function advance(time: VirtualTime, ms: number) {
  const end = time.elapsed_ms() + ms
  await microtasks_drain()
  while (time.run_next_elapsed(end)) await microtasks_drain()
  await microtasks_drain()
}

type Fault = 'clock mismatch' | 'full stream' | 'another grant'
type Frame = { type: string; connectRequestId?: string; storeId?: string }

// Only the browser and the network are simulated. The adapter owns the retry timer.
function network(time: VirtualTime, board: Board, fault: Fault, requests: Frame[]) {
  let attempt = 0
  class Wire {
    static OPEN = 1
    readyState = 0
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
    onclose?: (event: { code?: number; reason?: string }) => void
    readonly id = 'page-' + ++attempt
    readonly server = {
      readyState: 1,
      send: (data: string) => time.timeout_set(() => this.onmessage?.({ data }), 1),
      close: (code?: number, reason?: string) => {
        this.close()
        time.timeout_set(() => this.onclose?.({ code, reason }), 1)
      },
    }

    constructor() {
      const offer = join_take(address)
      time.timeout_set(() => {
        expect(board.session_open(this.id, 'draw', this.server)).toBe(true)
        this.readyState = 1
        this.onopen?.()
        if (offer) this.send(offer[1])
      }, 1)
    }

    send(text: string) {
      const message = JSON.parse(text)
      requests.push(message)
      if (attempt === 1 && message.type === 'push') {
        if (fault === 'clock mismatch') message.clientClock++
        if (fault === 'full stream' && message.clientClock === 1) {
          // Add no-ops to a real edit until its outcome fills the window.
          const fields = message.diff['shape:first'][1].meta[1]
          for (let i = 0; i < 32768; i++) fields['f' + i] = ['delete']
        }
      }
      time.timeout_set(() => {
        board.session_message(this.id, this.server, JSON.stringify(message))
      }, 1)
    }

    close() {
      this.readyState = this.server.readyState = 3
      board.session_close(this.id, this.server)
    }
  }
  const globals = globalThis as Record<string, unknown>
  const before = ['window', 'document', 'WebSocket'].map(name =>
    [name, Object.getOwnPropertyDescriptor(globals, name)] as const)
  Object.assign(globals, {
    window: Object.assign(new EventTarget(), { devicePixelRatio: 1 }),
    document: new EventTarget(), WebSocket: Wire,
  })
  return () => {
    for (const [name, desc] of before) {
      if (desc) Object.defineProperty(globals, name, desc)
      else Reflect.deleteProperty(globals, name)
    }
  }
}

for (const fault of ['clock mismatch', 'full stream', 'another grant'] as const) {
  test('the paired page reconnects without error or lost ink after ' + fault, async () => {
    const time = new VirtualTime()
    const restore = globals_install(time, new Prng(924))
    const board = open_board(time)
    const requests: Frame[] = []
    const unplug = network(time, board, fault, requests)
    const holder = { readyState: 1, send() {}, close() { this.readyState = 3 } }
    const join = new SyncJoin(address, schema.serialize(), 8, stream)
    const socket = new StagedSocket(new Adapter(async () => address.href),
      () => () => {}, { set() {} }, join)
    const store = createTLStore({ schema })
    const events: string[] = []
    socket.onStatusChange(event => events.push(event.status))
    const client = new sync.TLSyncClient<TLRecord, TLStore>({
      store, socket, presence: atom('presence', null), didCancel: () => false, onLoad() {},
      onSyncError: reason => events.push(reason),
    })
    try {
      if (fault === 'another grant') {
        const guest = { id: '0000000000000003', name: 'visitor' }
        expect(board.session_open('holder', 'draw', holder, guest)).toBe(true)
        board.session_message('holder', holder, JSON.stringify({
          type: 'connect', connectRequestId: 'holder', protocolVersion: 8,
          schema: schema.serialize(), storeId: stream, lastServerClock: -1,
        }))
      }
      await advance(time, 50)
      const first = sketch_square('shape:first', 1)
      const changed = { ...first, meta: { changed: 1 } } as TLRecord
      const pending = sketch_square('shape:pending', 2)
      const offline = sketch_square('shape:offline', 3)
      if (fault === 'full stream') {
        store.put([first])
        await advance(time, 100)
        store.put([changed])
        await advance(time, 100)
        expect(board.shapes()).toEqual([changed])
      }
      store.put([pending])
      await advance(time, 100)
      expect(events).toEqual(['online', 'offline'])
      store.put([offline])
      if (fault === 'another grant') {
        // The second handshake also arrives before the other grant lets go.
        await advance(time, 500)
        expect(events).toEqual(['online', 'offline', 'online', 'offline'])
        board.session_close('holder', holder)
      }
      await advance(time, 900)
      const attempts = fault === 'another grant' ? 3 : 2
      expect(events).toEqual(Array.from({ length: 2 * attempts - 1 },
        (_, i) => i % 2 ? 'offline' : 'online'))
      const ids = requests.filter(r => r.type === 'connect')
      expect(ids.map(r => r.storeId)).toEqual(Array(attempts).fill(stream))
      expect(ids[0]!.connectRequestId).toBe('yink-open')
      expect(new Set(ids.map(r => r.connectRequestId)).size).toBe(attempts)
      const expected = fault === 'full stream' ? [changed, pending, offline] : [pending, offline]
      expect(board.shapes()).toEqual(expected)
      for (const shape of expected) expect(store.get(shape.id)).toEqual(shape)
    } finally {
      client.close()
      socket.close()
      board.destroy()
      unplug()
      restore()
    }
  })
}

// The package ships its original TypeScript alongside the patched ESM build.
const original = new URL('../src/lib/', import.meta.resolve('@tldraw/sync-core'))
const { TLSyncClient }: typeof sync = await import(new URL('TLSyncClient.ts', original).href)
const { TLSocketRoom }: typeof sync = await import(new URL('TLSocketRoom.ts', original).href)

async function reconnect(Client: typeof TLSyncClient, Room: typeof TLSocketRoom, track: boolean) {
  const time = new VirtualTime()
  const restore = globals_install(time, new Prng(408))
  const board = open_board(time)
  const { storage } = board['room']
  if (!track) Reflect.deleteProperty(storage, 'getPushStream')
  expect('getPushStream' in storage).toBe(track)
  const room = new Room<TLRecord, { holder: string }>({ schema, storage })
  const frames: Frame[] = []
  const wire = {
    readyState: 1,
    send(text: string) {
      const frame = JSON.parse(text)
      frames.push(frame)
      time.timeout_set(() => socket.message_deliver(frame), 1)
    },
    close() { this.readyState = 3 },
  }
  const socket = new ClientSocket(message => {
    const text = JSON.stringify(message)
    frames.push(JSON.parse(text))
    time.timeout_set(() => room.handleSocketMessage('a', text), 1)
  }, () => { throw Error('unexpected restart') })
  Object.assign(socket, { pushStoreId: stream })
  const store = createTLStore({ schema })
  const client = new Client<TLRecord, TLStore>({
    store, socket, presence: atom('presence', null), didCancel: () => false, onLoad() {},
    onSyncError(reason) { throw Error(reason) },
  })
  const connect = () => {
    wire.readyState = 1
    room.handleSocketConnect({ sessionId: 'a', socket: wire, meta: { holder: 'device:pen' } })
    socket.status_set('online')
  }
  try {
    connect()
    await advance(time, 100)
    const shape = sketch_square('shape:a', 1)
    store.put([shape])
    await advance(time, 100)
    expect(room.getRecord(shape.id)).toEqual(shape)
    room.handleSocketClose('a', wire)
    socket.status_set('offline')
    const moved = sketch_square('shape:a', 2)
    store.put([moved])
    room.storage.transaction(tx => tx.set(shape.id, sketch_square('shape:a', 3)))
    await advance(time, 100)
    const start = frames.length
    connect()
    await advance(time, 200)
    expect(frames.slice(start).map(f => f.type)).toEqual(['connect', 'connect', 'push', 'data'])
    expect(room.getRecord(shape.id)).toEqual(moved)
    expect(store.get(shape.id)).toEqual(moved)
    // Request ids are random. Check both echoes before naming them by order.
    for (const [i, offset] of [0, start].entries()) {
      const request = frames[offset]!
      const response = frames[offset + 1]!
      expect(request.connectRequestId).toBeString()
      expect(response.connectRequestId).toBe(request.connectRequestId)
      request.connectRequestId = response.connectRequestId = String(i)
    }
    return { hello: frames[0]!, frames: frames.slice(1),
      room: room.getCurrentSnapshot(), page: store.serialize('document') }
  } finally {
    client.close()
    room.close()
    board.destroy()
    restore()
  }
}

test('patched page reconnects without getPushStream like the original pair', async () => {
  const expected = await reconnect(TLSyncClient, TLSocketRoom, false)
  const actual = await reconnect(sync.TLSyncClient, sync.TLSocketRoom, false)
  // Only the very first connect can advertise a stream to an unknown room.
  expect(actual).toEqual({ ...expected, hello: { ...expected.hello, storeId: stream } })
})

test('page without storeId reconnects to the patched room like the original pair', async () => {
  const expected = await reconnect(TLSyncClient, TLSocketRoom, false)
  const actual = await reconnect(TLSyncClient, sync.TLSocketRoom, true)
  expect(actual).toEqual(expected)
})
