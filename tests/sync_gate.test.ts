// Drives the real patched TLSyncClient and Board through tests/sync_gate.ts so the journey's
// WebSocket fault controller is verified before a browser run.

import { expect, test } from 'bun:test'
import * as sync from '@tldraw/sync-core'
import { atom, createTLSchema, createTLStore, type TLRecord, type TLStore } from 'tldraw'
import '../src/shared/card_geo'
import { record_plain, segment_points } from '../src/shared/ink_points'
import { Board } from '../src/server/board'
import { Prng } from '../src/simulation/prng'
import { ClientSocket } from '../src/simulation/simulated_client'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { sketch_square, sketch_stroke } from '../src/simulation/test_sketch'
import { globals_install, microtasks_drain, VirtualTime } from '../src/simulation/virtual_time'
import { sync_gate_controller, type SyncClientRoute, type SyncSocket } from './sync_gate'

const schema = createTLSchema()

async function advance(time: VirtualTime, ms: number) {
  const end = time.elapsed_ms() + ms
  await microtasks_drain()
  while (time.run_next_elapsed(end)) await microtasks_drain()
  await microtasks_drain()
}

function make_client(
  name: string,
  board: Board,
  time: VirtualTime,
  handle?: (route: SyncClientRoute) => void,
) {
  const store = createTLStore({ schema })
  let send_from_page: (msg: string) => void = () => {}
  let id_seq = 0
  const socket = new ClientSocket(
    (msg) => send_from_page(JSON.stringify(msg)),
    () => {
      throw new Error('unexpected restart')
    },
  )
  const client = new sync.TLSyncClient<TLRecord, TLStore>({
    store,
    socket,
    presence: atom('presence', null),
    didCancel: () => false,
    onLoad() {},
    onSyncError(reason) {
      throw new Error(reason)
    },
  })

  function connect() {
    const sid = `${name}-${++id_seq}`
    let on_page_msg: ((m: string | Buffer) => void) | undefined
    let on_server_msg: ((m: string | Buffer) => void) | undefined
    let on_page_close: ((code?: number, reason?: string) => void) | undefined
    let on_server_close: ((code?: number, reason?: string) => void) | undefined
    let open = true
    const close_page = () => {
      if (!open) return
      open = false
      socket.status_set('offline')
      on_page_close?.(1000, '')
    }
    const board_ws = {
      readyState: 1,
      send(data: string) {
        time.timeout_set(() => {
          if (on_server_msg) on_server_msg(data)
          else socket.message_deliver(JSON.parse(data))
        }, 1)
      },
      close() {
        this.readyState = 3
        on_server_close?.(1000, '')
      },
    }
    const server_route: SyncSocket = {
      onMessage: (fn) => {
        on_server_msg = fn
      },
      onClose: (fn) => {
        on_server_close = fn
      },
      send: (msg) => {
        time.timeout_set(() => board.session_message(sid, board_ws, String(msg)), 1)
      },
      close: async () => {
        if (board_ws.readyState !== 3) {
          board_ws.readyState = 3
          board.session_close(sid, board_ws)
        }
      },
    }
    const page_route: SyncClientRoute = {
      onMessage: (fn) => {
        on_page_msg = fn
      },
      onClose: (fn) => {
        on_page_close = fn
      },
      send: (msg) => {
        if (!open) return
        time.timeout_set(() => socket.message_deliver(JSON.parse(String(msg))), 1)
      },
      close: async () => close_page(),
      connectToServer: () => {
        expect(board.session_open(sid, 'draw', board_ws)).toBe(true)
        return server_route
      },
    }
    send_from_page = (text) => {
      if (!open) return
      if (on_page_msg) on_page_msg(text)
      else server_route.send(text)
    }
    if (handle) handle(page_route)
    else page_route.connectToServer()
    if (open) socket.status_set('online')
  }

  return { store, client, connect }
}

test('sync_gate drops commit answers, holds offline, and tracks reconnect replay', async () => {
  const time = new VirtualTime()
  const restore = globals_install(time, new Prng(42))
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ disk, time })
  const { gate, handle } = sync_gate_controller()
  const pen1 = make_client('pen1', board, time, handle)
  const pen2 = make_client('pen2', board, time)

  try {
    pen1.connect()
    pen2.connect()
    await advance(time, 100)
    expect(gate.state.connects).toBe(1)

    const contested = sketch_square('shape:contested', 50)
    pen1.store.put([contested])
    await advance(time, 100)
    expect(gate.state.acks_passed).toBe(1)
    expect(pen2.store.get(contested.id)).toEqual(contested)

    // Drop answers while pen1 draws, extends and creates a shape it will later undo.
    gate.drop_answers()
    const seg_a = sketch_stroke('shape:stroke', 80, 120, [[0, 0], [20, 10]])
    const seg_b = sketch_stroke('shape:stroke', 80, 120, [[0, 0], [20, 10], [40, 20]])
    const seg_c = sketch_stroke('shape:stroke', 80, 120, [[0, 0], [20, 10], [40, 20], [70, 35]])
    const committed = sketch_square('shape:committed', 100)
    const undo = sketch_square('shape:undo', 260)

    pen1.store.put([seg_a])
    await advance(time, 100)
    pen1.store.put([seg_b, committed])
    await advance(time, 100)
    pen1.store.put([undo])
    await advance(time, 100)
    expect(gate.state.acks_dropped).toBe(3)
    expect(pen2.store.get(undo.id)).toEqual(undo)

    // Offline: pen1 undoes `undo`, extends the stroke, and moves `contested`.
    await gate.offline()
    pen1.connect()
    await advance(time, 50)
    expect(gate.state.connects).toBe(1)

    pen1.store.remove([undo.id])
    pen1.store.put([seg_c, sketch_square('shape:contested', 300)])

    // Meanwhile pen2 moves `committed`, adds `peer`, and moves `contested`.
    const peer_committed = sketch_square('shape:committed', 400)
    const peer_added = sketch_square('shape:peer', 500)
    pen2.store.put([peer_committed, peer_added, sketch_square('shape:contested', 200)])
    await advance(time, 100)

    const before = gate.state.pushes.length
    gate.reconnect()
    pen1.connect()
    await advance(time, 200)

    expect(gate.state.connects).toBe(2)
    expect(gate.state.last_next_clock).toBeGreaterThanOrEqual(3)
    const replayed = gate.state.pushes.slice(before)
    expect(replayed.length).toBeGreaterThan(0)
    expect(replayed.every((diff) => !(committed.id in diff))).toBe(true)

    const on_mac = new Map(board.shapes().map((shape) => [shape.id, shape]))
    expect(on_mac.get(seg_c.id)).toEqual(seg_c)
    expect(on_mac.get(undo.id)).toBeUndefined()
    expect(on_mac.get(committed.id)).toEqual(peer_committed)
    expect(on_mac.get(peer_added.id)).toEqual(peer_added)
    expect(on_mac.get(contested.id)).toEqual(sketch_square('shape:contested', 300))
    expect(pen1.store.get(committed.id)).toEqual(peer_committed)
    expect(pen2.store.get(seg_c.id)).toEqual(seg_c)
    expect(pen2.store.get(undo.id)).toBeUndefined()
    // `/api/drawing.json` returns `record_plain`, while the browser store keeps packed paths.
    const plain = record_plain(on_mac.get(seg_c.id)!) as unknown as {
      props: { segments: unknown[] }
    }
    const packed = pen2.store.get(seg_c.id)! as unknown as { props: { segments: unknown[] } }
    const pts = (shape: { props: { segments: unknown[] } }) =>
      shape.props.segments.flatMap((seg) => segment_points(seg as never).map(({ x, y }) => [x, y]))
    expect(pts(plain)).toEqual([[0, 0], [20, 10], [40, 20], [70, 35]])
    expect(pts(packed)).toEqual([[0, 0], [20, 10], [40, 20], [70, 35]])
  } finally {
    pen1.client.close()
    pen2.client.close()
    board.destroy()
    restore()
  }
})
