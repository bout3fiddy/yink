// Deterministic simulation of the whole system: the production board, the production
// uploader, and real sync clients, joined by a simulated network and disk, all driven from
// one seed on a virtual clock.
//
// Each run injects the faults the real system meets (the iPad sleeping, the server dying,
// the server dying in the middle of a save) and checks, as it goes and at the end:
//
//   Fidelity     A fetch never returns an image of anything but the current document.
//   Durability   A restart restores exactly the last board written to disk, a push is answered
//                only once the disk holds it (Canvas AckedKept), and no change waits longer
//                than `save_delay_ms_max` to be written. A commit that fails lets its page go
//                as a drop, to connect and push again; no page is shown a sync error.
//   Convergence  Once faults stop, every device and the disk hold the same document.
//   Liveness     Once faults stop, a fetch succeeds.
//
// The native scene runs in the same world: a host agent edits it and retries its requests
// (`simulated_agent.ts`), and both pens carry the board's shared Undo history
// (`simulated_pad.ts`), tapping Undo and Redo while revisions arrive, the socket drops and the
// board dies on either side of the revision commit. On top of the four above:
//
//   Acknowledged A revision the board acknowledged is still a revision after any restart.
//   Exactly once A request is written at most once, however often and whenever it is retried.
//   Receipt      The same Send, even with its answer lost, names just one durable event.
//   Settled      Once faults stop, the journal has nothing pending, each pen's history asks
//                nothing of the board and has seen its newest revision, and Undo tapped until
//                it ends leaves every device and the disk agreeing again.

import { TLSyncErrorCloseEventCode } from '@tldraw/sync-core'
import type { TLPage, TLShape } from 'tldraw'
import { pages_listed, type PageLike } from '../client/board_pages'
import { drawing_uploader_create, type DrawingUploader } from '../client/drawing_uploader'
import { revert_answer, type Revert } from '../client/native_history'
import { StagedSocket } from '../client/staged_socket'
import { Board, type ImageResult } from '../server/board'
import { BoardEvents } from '../server/board_events'
import { plain_words_valid } from '../server/board_multiplayer'
import { native_outcome_reply, native_reply_json } from '../server/http_native'
import { journal_read, type NativeOutcome } from '../server/native_scene'
import { scene_request_parse } from '../server/native_scene_request'
import { envelope_decode, type FileName } from '../server/storage'
import { early_watchers_max } from '../server/voice_early'
import { uuid_v7 } from '../runtime/runtime'
import { assert, AssertionError } from '../shared/assert'
import { ask_title } from '../shared/board_asks'
import { board_name_clean } from '../shared/board_session'
import { record_authorize } from '../shared/canvas_rules'
import {
  fetch_wait_ms_max,
  render_delay_ms,
  save_delay_ms_max,
  upload_attempts_count_max,
  upload_retry_delay_ms,
} from '../shared/constants'
import { document_hash, shapes_count, type DocumentRecord } from '../shared/document_hash'
import { record_plain } from '../shared/ink_points'
import { shape_as_guest } from '../shared/multiplayer'
import { native_marker_read } from '../shared/native_scene'
import { page_name_length_max, page_name_unplain_pattern } from '../shared/page_name'
import { page_hashes } from '../shared/page_shots'
import type { BoardEvent } from '../shared/whiteboard'
import { Prng } from './prng'
import {
  agent_stats_zero,
  shape_token,
  SimulatedAgent,
  type AgentRequest,
} from './simulated_agent'
import { ClientSocket, push_committed, SimulatedClient, type Connection } from './simulated_client'
import { SimulatedCrash, SimulatedDisk } from './simulated_disk'
import { line_simulate } from './simulated_line'
import { media_simulate } from './simulated_media'
import { SimulatedPad } from './simulated_pad'
import { schedule_simulate } from './simulated_schedule'
import { SimulatedTalker, talker_stats_zero } from './simulated_talker'
import { todos_simulate } from './simulated_todos'
import { workflows_simulate } from './simulated_workflows'
import { globals_install, microtasks_drain, VirtualTime } from './virtual_time'

type Step = 'draw' | 'send' | 'resend' | 'edit' | 'retry' | 'undo' | 'talk' | 'restart'
  | { readonly jump_ms: number }
type Reply = 'push' | 'receipt' | 'edit' | 'revert' | 'upload' | 'piece'

// Keep the person's steps fixed while replaying a seed. Indices start at zero on an
// initialized board, including its first open, subsequent opens and writes while settling.
type Recording = {
  readonly steps: readonly Step[]
  readonly crash?: { readonly index: number; readonly when: 'before' | 'after' }
  // A write that fails, as on a full disk, while the process lives on.
  readonly fail?: number
  readonly lose_reply?: number
}
export type SimulationOptions = { readonly seed: number } &
  (Recording | { readonly steps_count: number })
export type SimulationResult = {
  readonly trace_hash: string
  readonly stats: Stats
  readonly writes: readonly FileName[]
  readonly at_crash: readonly FileName[] | null
  readonly replies: readonly Reply[]
  readonly lost: Reply | null
  readonly receipts: number
  // Pages the board let go as a drop, and how many writes came before each recorded step.
  readonly drops: number
  readonly step_writes: readonly number[]
}

const stats_zero = {
  edits: 0,
  connects: 0,
  disconnects: 0,
  crashes: 0,
  crashes_during_write: 0,
  restarts: 0,
  uploads: 0,
  fetches_image: 0,
  fetches_empty: 0,
  fetches_stale: 0,
  taps: 0,
  reverts_written: 0,
  reverts_refused: 0,
  ...agent_stats_zero,
  ...talker_stats_zero,
}
export type Stats = typeof stats_zero

const steps_count_max = 100_000
const seed_offset_library = 0x4000_0000
const step_ms_max = 600
const latency_ms_max = 40
const render_ms_max = 120
const shapes_pool_count = 24
const settle_ms = 20_000
const events_per_step_count_max = 100_000
const session = 'default'
const undo_walk_taps_max = 64
const undo_walk_tap_ms = 400
const recorded_step_ms = 400
// "Try again later": a page let go with it connects again.
const drop_code = 1013
const png_signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
// Replaying a recording sends this exact piece again, even if its first reply never came.
const piece = {
  take: '00000000-0000-4000-8000-000000000001', page: 'page:page', phrase: 1, piece: 0,
  start_ms: 0, end_ms: 1000, ids: ['shape:talk'], closed: true,
  audio: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64'),
}

export async function simulate(options: SimulationOptions): Promise<SimulationResult> {
  const steps_count = 'steps' in options ? options.steps.length : options.steps_count
  assert(steps_count > 0, 'steps count is positive')
  assert(steps_count <= steps_count_max, 'steps count is bounded')
  // The sync library batches on animation frames, which do not exist here, unless it is told
  // it is under test. `bun test` sets this; `bun run simulate` sets it in its script.
  assert(process.env.NODE_ENV === 'test', 'simulation runs with NODE_ENV=test')

  const prng = new Prng(options.seed)
  const time = new VirtualTime()
  // The library draws random ids from a pool it refills now and then, so how much randomness
  // it consumes depends on what ran earlier in the process. It gets a stream of its own, so
  // that it can never shift the simulator's decisions.
  const globals_restore = globals_install(time, new Prng(options.seed + seed_offset_library))
  const random_uuid = crypto.randomUUID
  try {
    // Board.queue_event uses randomUUID directly, bypassing getRandomValues.
    let id = 0
    crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`
    const simulator = new Simulator(prng, time, 'steps' in options ? options : undefined)
    await simulator.run(steps_count)
    return simulator.result()
  } finally {
    crypto.randomUUID = random_uuid
    globals_restore()
  }
}

class Simulator {
  private readonly disk = new SimulatedDisk()
  private readonly clients: SimulatedClient[] = []
  private readonly uploaders: DrawingUploader[] = []
  private readonly stats: Stats = { ...stats_zero }
  private board: Board | null = null
  private failure: unknown = null
  private trace_hash = 0x811c9dc5
  // The model the board is checked against.
  private durable_hash: string | null = null
  private clock_observed = 0
  private clock_durable: number | null = null
  private unsaved_since_ms: number | null = null
  private readonly pads: SimulatedPad[] = []
  private readonly agent: SimulatedAgent
  private readonly talker: SimulatedTalker
  // The newest revision the board has acknowledged, to an agent or to a pen.
  private revision_acknowledged = 0
  private revision_saved = 0
  private journal: ReturnType<typeof journal_read> = null
  private readonly committed = new Map<string, number>()
  private request: { request_id: string; text: string; include_sketch: false } | null = null
  private receipt: BoardEvent | null = null
  private piece_kept = false
  private receipts = 0
  private readonly writes: FileName[] = []
  private at_crash: FileName[] | null = null
  private readonly replies: Reply[] = []
  private lost: Reply | null = null
  private fail_used = false
  private drops = 0
  private readonly step_writes: number[] = []

  constructor(
    private readonly prng: Prng,
    private readonly time: VirtualTime,
    private readonly recording?: Recording,
  ) {
    this.agent = new SimulatedAgent(prng, this.stats)
    this.talker = new SimulatedTalker(prng, this.stats)
    this.disk.on_write = (name, bytes) => {
      if (name === 'board.snapshot') this.board_written(bytes)
      if (name === 'takes.state' && recording) {
        assert(!this.piece_kept, 'the recorded piece was written once')
        this.piece_kept = true
      }
      // A room commit is already a revision commit, even if the old-file
      // copies never happen. Only the very first snapshot predates the journal.
      if (name === 'native.journal' || (name === 'board.snapshot' && this.journal !== null)) {
        this.journal = journal_read(this.disk)
        assert(this.journal?.pending === null, 'Revisions: Settled at every write')
        assert(this.journal.sequence_next - 1 === this.revision_saved, 'Revisions: same head')
        const entry = this.journal.entries.at(-1)
        if (entry?.request_id) {
          // A lost reply leaves no trace at the agent. Count the commits independently.
          const prior = this.committed.get(entry.request_id)
          assert(!prior || prior === entry.sequence, 'Revisions: Once')
          this.committed.set(entry.request_id, entry.sequence)
        }
      }
      if (name === 'events.state') {
        const events = BoardEvents.read(this.disk).chat().events
        assert(events.length === 1 && !this.receipt, 'one Send makes one durable event')
        this.receipt = events[0]!
      }
    }
    Board.initialize_native(this.disk, '0000000000000001', '0000000000000002')
    if (recording) {
      const written = this.disk.on_write
      this.disk.on_write = (name, bytes) => {
        written(name, bytes)
        const index = this.writes.push(name) - 1
        const fault = recording.crash
        if (fault?.when === 'after' && fault.index === index) {
          this.disk.dead = true
          throw new SimulatedCrash()
        }
        this.arm_next()
      }
    }
    this.board = this.open()

    this.pad_create('ipad')
    this.pad_create('second-pen')
    this.stage_create('mac')
  }

  result(): SimulationResult {
    return {
      trace_hash: (this.trace_hash >>> 0).toString(16),
      stats: this.stats,
      writes: this.writes,
      at_crash: this.at_crash,
      replies: this.replies,
      lost: this.lost,
      receipts: this.receipts,
      drops: this.drops,
      step_writes: this.step_writes,
    }
  }

  async run(steps_count: number): Promise<void> {
    if (this.recording) {
      this.connect_all()
      await this.run_for(recorded_step_ms)
    }
    for (let step = 0; step < steps_count; step += 1) {
      if (this.recording) {
        const action = this.recording.steps[step]!
        this.step_writes.push(this.writes.length)
        this.action(action)
        await this.run_for(recorded_step_ms)
        if (action === 'draw' && !this.at_crash) {
          const records = this.pads[0]!.client.records()
          assert(shapes_count(records) > 0, 'the pen still has ink after the push')
          assert(document_hash(records) === this.board?.document_state().hash, 'the push landed')
        }
      } else {
        this.action_random()
        await this.run_for(this.prng.between(1, step_ms_max))
      }
    }
    await this.settle()
    await this.undo_walk()
    if (!this.recording) await media_simulate(this.prng, (event) => this.trace(event))
    if (!this.recording) schedule_simulate(this.prng, (event) => this.trace(event))
    if (!this.recording) await line_simulate(this.prng, (event) => this.trace(event))
    if (!this.recording) await todos_simulate(this.prng, (event) => this.trace(event))
    if (!this.recording) await workflows_simulate(this.prng, (event) => this.trace(event))
    if (!this.recording) await this.uploader_reconnect_check()
    for (const pad of this.pads) pad.close()
    for (const uploader of this.uploaders) uploader.stop()
    for (const client of this.clients) client.close()
    if (this.board !== null) this.board.destroy()
  }

  // Setup.

  private client_create(
    name: string,
    role: 'draw' | 'stage',
    on_load: () => void = () => undefined,
  ): SimulatedClient {
    const client = new SimulatedClient(
      name,
      role,
      (sender, message) => this.network_to_server(sender, message),
      (requester) => this.client_restart(requester),
      on_load,
    )
    this.clients.push(client)
    return client
  }

  // A pen is a pad from its first load on: the shared history is installed on a loaded board.
  private pad_create(name: string): void {
    const client = this.client_create(name, 'draw', () => {
      if (this.pads.every((pad) => pad.client !== client)) {
        this.pads.push(new SimulatedPad(client, this.revert_over_network()))
      }
    })
    assert(client.role === 'draw', 'a pad draws')
  }

  // A pen's revert is an HTTP request: it reaches the board with or without the socket, the
  // board's reply is put in the words a response carries, and the page reads them back.
  private revert_over_network(): Revert {
    return (sequence, seen) =>
      new Promise((resolve) => {
        const lost = { kind: 'failed', message: 'The computer did not answer. Try again.' } as const
        const answer = (outcome: NativeOutcome) => {
          if (outcome.kind === 'written') {
            assert(outcome.reverts === sequence, 'Canvas: Undo takes back the selected revision')
            assert(seen === undefined || seen + 1 === outcome.sequence, 'Canvas: Latest')
            if (this.drop('revert')) return resolve(lost)
          }
          this.revert_decided(outcome)
          const { status, body } = native_reply_json(native_outcome_reply(session, outcome))
          const read = revert_answer(status, body as Record<string, unknown>, sequence, seen)
          this.time.timeout_set(() => resolve(read), this.prng.between(1, latency_ms_max))
        }
        this.time.timeout_set(() => {
          const board = this.board

          if (board === null) resolve(lost)
          else answer(board.native.revert(sequence, seen, () => true))
        }, this.prng.between(1, latency_ms_max))
      })
  }

  private revert_decided(outcome: NativeOutcome): void {
    if (outcome.kind === 'written') {
      assert(outcome.reverts !== null, 'a revert takes one revision back')
      this.acknowledge(outcome.sequence)
      this.stats.reverts_written += 1
    } else if (outcome.kind !== 'unavailable') this.stats.reverts_refused += 1
  }

  private acknowledge(sequence: number): void {
    assert(this.board !== null, 'only a running board acknowledges')
    assert(sequence <= this.board.native.revision, 'an acknowledged revision exists')
    this.revision_acknowledged = Math.max(this.revision_acknowledged, sequence)
  }

  private readonly failed = (error: unknown): void => {
    this.failure ??= error
  }

  private stage_create(name: string): void {
    const stage = this.client_create(name, 'stage')
    const uploader = drawing_uploader_create({
      time: this.time,
      records: () => stage.records(),
      render: () => this.render(stage.records()),
      upload: (hash, bytes) => this.upload(hash, bytes),
    })
    stage.store.listen(() => uploader.change_notify(), { scope: 'document' })
    stage.socket.onStatusChange(({ status }) => {
      if (status === 'online') uploader.online_notify()
    })
    this.uploaders.push(uploader)
  }

  // The fake renderer: an "image" is the PNG signature followed by the hash of what was
  // drawn. That lets a check read back, from the bytes alone, which document an image shows.
  private render(records: readonly DocumentRecord[]): Promise<Uint8Array> {
    const image = new Uint8Array([...png_signature, ...encode(document_hash(records))])
    return new Promise((resolve) => {
      this.time.timeout_set(() => resolve(image), this.prng.between(1, render_ms_max))
    })
  }

  private upload(hash: string, bytes: Uint8Array): Promise<boolean> {
    assert(image_hash(bytes) === hash, 'an upload is labelled with what it shows')
    return new Promise((resolve) => {
      this.time.timeout_set(() => {
        const stored = this.server_run((board) => board.image_put(hash, bytes))
        if (stored === true && this.drop('upload')) return resolve(false)
        if (stored === true) this.stats.uploads += 1
        resolve(stored === true)
      }, this.prng.between(1, latency_ms_max))
    })
  }

  // Time.

  private async run_for(duration_ms: number): Promise<void> {
    const until_ms = this.time.elapsed_ms() + duration_ms
    // Whatever the last action resolved is observed before the world moves on.
    await microtasks_drain()
    this.observe()
    for (let events = 0; events <= events_per_step_count_max; events += 1) {
      assert(events < events_per_step_count_max, 'a step runs a bounded number of events')
      let ran = false
      try {
        ran = this.time.run_next_elapsed(until_ms)
      } catch (error) {
        if (!(error instanceof SimulatedCrash)) throw error
        this.crash(true)
        ran = true
      }
      await microtasks_drain()
      this.observe()
      if (!ran) break
    }
    assert(this.time.elapsed_ms() === until_ms, 'the step ends on time')
  }

  // Runs one call into the server. A simulated crash inside it takes the server down.
  private server_run<T>(run: (board: Board) => T): T | undefined {
    if (this.board === null) return undefined
    try {
      return run(this.board)
    } catch (error) {
      // BoardEvents reads back even a failed write. A dead disk trips its restart guard.
      const guard = 'cannot determine the durable event journal; restart required'
      const unreadable = this.disk.dead && error instanceof AssertionError &&
        error.message === `Assertion failed: ${guard}`
      if (!(error instanceof SimulatedCrash) && !unreadable) throw error
      this.crash(true)
      return undefined
    }
  }

  // Network.

  private drop(reply: Reply): boolean {
    if (!this.recording) return false
    const index = this.replies.push(reply) - 1
    if (this.recording.lose_reply !== index) return false
    this.lost = reply
    this.trace(`lost ${reply} ${index}`)
    return true
  }

  private network_to_server(client: SimulatedClient, message: object): void {
    const connection = client.connection
    if (connection === null) return
    const text = JSON.stringify(message)
    const at_ms = this.delivery_at_ms(connection.to_server_at_ms)
    connection.to_server_at_ms = at_ms
    this.time.timeout_set(() => {
      if (!connection.open) return
      this.trace(`to-server ${client.name}`)
      this.server_run((board) => {
        board.session_message(client.session_id, connection.server_socket, text)
      })
    }, at_ms - this.time.elapsed_ms())
  }

  private network_to_client(client: SimulatedClient, connection: Connection, text: string): void {
    if (!connection.open) return
    const message = JSON.parse(text)
    if (push_committed(message)) this.acked_kept()
    const at_ms = this.delivery_at_ms(connection.to_client_at_ms)
    connection.to_client_at_ms = at_ms
    this.time.timeout_set(() => {
      if (!connection.open) return
      this.trace(`to-client ${client.name}`)
      if (this.recording && push_committed(message) && this.drop('push')) {
        return this.client_restart(client)
      }
      client.socket.message_deliver(message)
    }, at_ms - this.time.elapsed_ms())
  }

  // A WebSocket delivers in order, so a message never arrives before the one sent before it.
  private delivery_at_ms(previous_at_ms: number): number {
    const at_ms = this.time.elapsed_ms() + this.prng.between(1, latency_ms_max)
    return Math.max(at_ms, previous_at_ms)
  }

  private connect(client: SimulatedClient): void {
    assert(this.board !== null, 'a client connects only to a running server')
    assert(client.connection === null, 'a client has one connection')
    const connection: Connection = {
      open: true,
      to_client_at_ms: 0,
      to_server_at_ms: 0,
      server_socket: {
        readyState: 1,
        send: (data) => this.network_to_client(client, connection, data),
        close: (code) => this.server_closed(client, connection, code),
      },
    }
    client.connection = connection
    const accepted = this.board.session_open(
      client.session_id, client.role, connection.server_socket,
    )
    assert(accepted, 'the simulation stays under the session limit')
    client.socket.status_set('online')
    this.stats.connects += 1
    this.trace(`connect ${client.name}`)
  }

  private connect_all(): void {
    for (const client of this.clients) {
      if (client.connection === null) this.connect(client)
    }
  }

  private connection_drop(client: SimulatedClient, connection: Connection): void {
    if (!connection.open) return
    connection.open = false
    connection.server_socket.readyState = 3
    if (client.connection === connection) {
      client.connection = null
      client.socket.status_set('offline')
    }
  }

  private disconnect(client: SimulatedClient): void {
    const connection = client.connection
    assert(connection !== null, 'only a connected client disconnects')
    this.connection_drop(client, connection)
    this.server_run((board) => board.session_close(client.session_id, connection.server_socket))
    this.stats.disconnects += 1
    this.trace(`disconnect ${client.name}`)
  }

  // The board lets a page go. After a drop the page connects again, as a browser's does; the
  // sync library's error code would stop it in front of the person.
  private server_closed(client: SimulatedClient, connection: Connection, code?: number): void {
    if (code === TLSyncErrorCloseEventCode) {
      this.failed(new AssertionError('Canvas: a page is let go as a drop, never an error'))
    }
    const dropped = code === drop_code && connection.open
    this.connection_drop(client, connection)
    if (!dropped) return
    this.drops += 1
    this.trace(`drop ${client.name}`)
    this.client_restart(client)
  }

  // The sync client asks for a fresh socket when it stops hearing from the server.
  private client_restart(client: SimulatedClient): void {
    if (client.connection !== null) this.disconnect(client)
    this.time.timeout_set(() => {
      if (this.board !== null && client.connection === null) this.connect(client)
    }, this.prng.between(1, latency_ms_max))
  }

  // Server lifecycle.

  private arm_next(): void {
    if (this.recording?.fail === this.writes.length && !this.fail_used) {
      this.fail_used = true
      this.disk.dies_on_fault = false
      this.disk.write_fault_armed = true
      return
    }
    const fault = this.recording?.crash
    if (this.at_crash || fault?.when !== 'before' || fault.index !== this.writes.length) return
    this.disk.dies_on_fault = true
    this.disk.write_fault_armed = true
  }

  // Opening saves the restart clock. Compare to the bytes from *before* opening, and
  // include that save itself among the places the machine can die.
  private open(): Board {
    const expected = this.durable_hash
    this.disk.revive()
    this.arm_next()
    let board: Board
    try {
      board = Board.open({ time: this.time, disk: this.disk })
    } catch (error) {
      if (!(error instanceof SimulatedCrash) || !this.disk.dead || this.at_crash) throw error
      this.crash(true)
      this.disk.revive()
      board = Board.open({ time: this.time, disk: this.disk })
    }
    const state = board.document_state()
    assert(state.hash === expected, 'a restart restores the last board written')
    this.clock_observed = state.clock
    return board
  }

  private crash(during_write: boolean): void {
    assert(this.board !== null || this.disk.dead, 'only a running or opening server crashes')
    const board = this.board
    this.board = null
    board?.destroy()
    for (const client of this.clients) {
      if (client.connection !== null) this.connection_drop(client, client.connection)
    }
    this.unsaved_since_ms = null
    this.stats.crashes += 1
    if (during_write) {
      this.stats.crashes_during_write += 1
      if (this.recording) {
        assert(this.disk.dead && !this.at_crash, 'the selected write killed the board once')
        this.at_crash = this.writes.slice()
      }
    }
    this.trace(`crash ${during_write ? 'during write' : 'between events'}`)
  }

  private restart(): void {
    assert(this.board === null, 'only a stopped server restarts')
    this.board = this.open()
    const revision = this.board.native.revision
    assert(revision >= this.revision_acknowledged, 'an acknowledged revision survives a restart')
    this.native_check()
    this.talker.check(this.board.takes)
    if (this.piece_kept) {
      const take = this.board.takes.view(piece.take)
      assert(take?.length_ms === piece.end_ms, 'the recorded piece survived the restart')
    }
    this.stats.restarts += 1
    this.trace(`restart ${this.board.document_state().hash}`)
  }

  // Called by the disk when a board write has landed: a save of the whole room, or a commit of
  // the room's own transaction, which the disk reports as the board it then holds (what
  // `read('board.snapshot')` returns), and fails before it commits when a fault is armed.
  // The hash is recomputed from the bytes, independently of the board, so the durability
  // check does not trust the code under test.
  private board_written(bytes: Uint8Array): void {
    const decoded = envelope_decode(bytes, 'board')
    assert(decoded.ok, 'a written board decodes')
    const snapshot = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as {
      clock: number
      documentClock?: number
      documents: Array<{ state: DocumentRecord & { meta?: unknown } }>
    }
    this.durable_hash = document_hash(snapshot.documents.map((document) => document.state))
    const document = snapshot.documents.find(({ state }) => state.typeName === 'document')
    this.revision_saved = native_marker_read(document?.state.meta)?.sequence ?? 0
    // A native write changes the room and saves it in one turn, before anything is observed.
    this.clock_durable = snapshot.documentClock ?? snapshot.clock
    this.unsaved_since_ms = null
  }

  private observe(): void {
    if (this.failure !== null) throw this.failure
    // A board whose disk died mid-write is dead, whatever it caught and went on to do.
    if (this.disk.dead && this.board !== null) this.crash(true)
    if (this.recording && this.board === null) {
      this.restart()
      this.connect_all()
    }
    if (this.board === null) return
    this.revisions_acknowledged(this.board)
    this.requests_receipt(this.board)
    this.canvas(this.board)
    this.pages_check()
  }

  // Revisions.Durable (Acknowledged). The room and the journal can be newer
  // than the last confirmation if a reply was lost.
  private revisions_acknowledged(board: Board): void {
    const acknowledged = this.revision_acknowledged
    assert(this.journal !== null, 'the board has a durable journal')
    assert(acknowledged < this.journal.sequence_next, 'Acknowledged: journal kept the revision')
    assert(acknowledged <= this.revision_saved, 'Acknowledged: room kept the revision')
    assert(acknowledged <= board.native.revision, 'Acknowledged: revision still readable')
  }

  // Requests.Replay. Compare the live queue with the receipt read independently at commit,
  // even when that reply never made it to the sender.
  private requests_receipt(board: Board): void {
    if (!this.request) return
    const actual = board.events.chat()
    const expected = this.receipt
    assert(actual.events.length === Number(!!expected), 'Requests: one event per commit')
    assert(actual.changes_count === actual.events.length, 'Requests: retries write nothing')
    if (!expected) return
    const event = actual.events[0]!
    assert(event.id === expected.id, 'Requests: receipt survives restart')
    assert(event.request_id === this.request.request_id, 'Requests: same request')
    assert(event.text === this.request.text, 'Requests: same words')
    assert(event.created_at_ms === expected.created_at_ms, 'Requests: same time')
  }

  // Canvas.AckedKept. Whenever the board answers a push, its disk holds the room as it is:
  // a restart restores the last board written, so it keeps every push a page was answered.
  private acked_kept(): void {
    const board = this.board
    if (board === null || board.document_state().hash === this.durable_hash) return
    this.failed(new AssertionError('Canvas: AckedKept, a push is answered once its disk holds it'))
  }

  private canvas(board: Board): void {
    const { clock, hash } = board.document_state()
    if (clock === this.clock_durable) {
      assert(hash === this.durable_hash, 'Canvas: a saved clock names the saved records')
    }
    if (clock !== this.clock_observed) {
      this.clock_observed = clock
      const unsaved = clock !== this.clock_durable
      if (unsaved && this.unsaved_since_ms === null) this.unsaved_since_ms = this.time.elapsed_ms()
    }
    if (this.unsaved_since_ms !== null) {
      const unsaved_ms = this.time.elapsed_ms() - this.unsaved_since_ms
      assert(unsaved_ms <= save_delay_ms_max, 'no change stays unsaved past the limit')
    }
  }

  // Workload.

  private action(step: Step): void {
    if (typeof step === 'object') {
      const before = Date.now()
      this.time.wall_step(step.jump_ms)
      assert(Date.now() === before + step.jump_ms, 'the sync clients see the clock change')
      this.trace(`jump ${step.jump_ms}`)
      return
    }
    if (step === 'restart') return this.crash(false)
    if (step === 'talk') {
      const outcome = this.server_run((board) => board.takes.piece(piece))
      if (outcome === undefined) return
      assert(outcome === 'kept' && this.piece_kept, 'the recording is durable before the reply')
      if (!this.drop('piece')) this.stats.pieces_kept += 1
      return
    }
    if (step === 'edit') return this.agent_edit()
    if (step === 'retry') {
      const request = this.agent.requests.at(-1)
      assert(request !== undefined, 'retry follows an agent edit')
      this.stats.agent_retries += 1
      return this.agent_send(request)
    }
    if (step === 'send' || step === 'resend') {
      if (step === 'send') {
        assert(!this.request, 'the recording has one Send')
        const request_id = uuid_v7(this.time.now_ms())
        this.request = { request_id, text: 'Which shape?', include_sketch: false }
      }
      const request = this.request
      assert(request !== null, 'a retry has the original request')
      const event = this.server_run((board) => board.queue_event(null, request))
      if (event === undefined) return
      assert(typeof event !== 'string', 'Send received a receipt')
      assert(event.id === this.receipt?.id, 'the receipt was durable before the reply')
      if (!this.drop('receipt')) this.receipts += 1
      return
    }
    const pad = this.pads[0]
    assert(pad !== undefined, 'the recording has a loaded pen')
    if (step === 'draw') return this.draw(pad.client)
    if (pad.tap('undo')) this.stats.taps += 1
  }

  private action_random(): void {
    const roll = this.prng.below(100)
    if (roll < 34) return this.edit()
    if (roll < 38) return this.talk()
    if (roll < 44) return this.fetch()
    if (roll < 54) return this.agent_edit()
    if (roll < 58) return this.agent_retry()
    if (roll < 70) return this.tap()
    if (this.board === null) {
      if (roll < 88) this.restart()
      return
    }
    if (roll < 80) return this.connect_random()
    if (roll < 88) return this.disconnect_random()
    if (roll < 90) return this.crash(false)
    if (roll < 94) {
      // The next write to disk will not complete. Either the server dies in the middle of it,
      // or that one write fails and the server lives to recover what it can in place.
      this.disk.dies_on_fault = this.prng.chance(0.7)
      this.disk.write_fault_armed = true
    }
  }

  // A person talks while they sketch, or their listener hears them. A piece the board
  // acknowledged is in its take after any restart (`simulated_talker.ts`).
  private talk(): void {
    const done = this.server_run((board) => this.talker.act(board.takes))
    if (done !== undefined) this.trace(done)
  }

  // The agent reads the scene and asks for an edit; the request and its answer each travel.
  private agent_edit(): void {
    if (this.board === null) return
    const request = this.agent.create(this.board.native.scene_read())
    this.trace(`agent edit ${request.edit.request_id}`)
    this.agent_send(request)
  }

  private agent_retry(): void {
    const request = this.agent.retry()
    if (request === null) return
    this.trace(`agent retry ${request.edit.request_id}`)
    this.agent_send(request)
  }

  private agent_send(request: AgentRequest): void {
    this.time.timeout_set(() => {
      const board = this.board
      if (board === null) return
      const { updates, deletes } = request.edit.request
      const hashes = updates.length || deletes.length ? board.native.scene_read().hashes : {}
      const decided = (outcome: NativeOutcome) => {
        this.trace(`agent ${request.edit.request_id} ${outcome.kind}`)
        if (outcome.kind === 'written') {
          for (const { record, base_hash } of updates) {
            assert(hashes[record.id] === base_hash, 'Canvas: UnchangedTarget on update')
          }
          for (const { id, base_hash } of deletes) {
            assert(hashes[id] === base_hash, 'Canvas: UnchangedTarget on delete')
          }
        }
        if (outcome.kind === 'written' || outcome.kind === 'replayed') {
          const entry = this.journal?.entries.find((e) => e.sequence === outcome.sequence)
          assert(entry?.request_id === request.edit.request_id, 'Acknowledged: same request')
          const added = entry.changes.find((change) => change.before === null)
          assert(added !== undefined, 'an edit adds a shape')
          assert(added.id === outcome.minted[0]?.id, 'Acknowledged: same shape')
          if (this.drop('edit')) return
        }
        const sequence = this.agent.decided(request, outcome)
        if (sequence !== null && this.board === board) this.acknowledge(sequence)
      }
      decided(board.native.edit(request.edit, () => true))
    }, this.prng.between(1, latency_ms_max))
  }

  // A pen taps Undo or Redo, if its button is live.
  private tap(): void {
    const pad = this.pads[this.prng.below(this.pads.length + 1)]
    if (pad === undefined) return
    const direction = this.prng.chance(0.7) ? 'undo' : 'redo'
    if (pad.tap(direction)) {
      this.stats.taps += 1
      this.trace(`tap ${pad.client.name} ${direction}`)
    }
  }

  private connect_random(): void {
    const candidates = this.clients.filter((client) => client.connection === null)
    const client = candidates[this.prng.below(candidates.length + 1)]
    if (client !== undefined) this.connect(client)
  }

  private disconnect_random(): void {
    const candidates = this.clients.filter((client) => client.connection !== null)
    const client = candidates[this.prng.below(candidates.length + 1)]
    if (client !== undefined) this.disconnect(client)
  }

  // A device draws, moves, or erases a shape, or renames a page. It may be offline while it does.
  private edit(): void {
    const candidates = this.clients.filter((client) => client.role === 'draw' && client.loaded)
    const client = candidates[this.prng.below(candidates.length + 1)]
    if (client === undefined) return
    if (this.prng.chance(0.08)) return this.page_rename(client)
    this.draw(client)
  }

  private page_rename(client: SimulatedClient): void {
    const page = client.records().find((record) => record.typeName === 'page') as
      | TLPage
      | undefined
    if (page === undefined) return
    const variant = this.prng.below(5)
    const name =
      variant === 0
        ? 'x'.repeat(200)
        : variant === 1
          ? `${' '.repeat(2000)}Tail`
          : variant === 2
            ? `First\n  ${'y'.repeat(80)}`
            : variant === 3
              ? 'Invoice\u202Etxt.paid'
              : `Page ${this.prng.between(1, 3)}`
    const pad = this.pads.find((candidate) => candidate.client === client)
    assert(pad !== undefined, 'a loaded pen is a pad')
    pad.person(() => {
      client.store.put([{ ...page, name }])
    })
    this.stats.edits += 1
    this.trace(`page_rename ${client.name} ${variant}`)
  }

  private pages_check(): void {
    for (const client of this.clients) {
      if (!client.loaded) continue
      const pages = client
        .records()
        .filter((record): record is DocumentRecord & PageLike => record.typeName === 'page')
      if (pages.length === 0) continue
      const listed = pages_listed(pages, null)
      const raw_by_id = new Map(pages.map((page) => [page.id, page.name ?? '']))
      for (const item of listed) {
        if (item.name === null) continue
        assert(
          Array.from(item.name).length <= page_name_length_max,
          'synced page names stay within page_name_length_max',
        )
        assert(!/[\n\r\t]/.test(item.name), 'synced page names stay on one line')
        assert(
          !page_name_unplain_pattern.test(item.name),
          'synced page names carry no bidi, tag, or surrogate marks',
        )
        assert(
          !/^\s{1025}/.test(raw_by_id.get(item.id) ?? ''),
          'synced page names stop scanning past the scan bound',
        )
      }
    }
  }

  private draw(client: SimulatedClient): void {
    const id = this.edit_target(client)
    const shape = client.store.get(id)
    const pad = this.pads.find((candidate) => candidate.client === client)
    assert(pad !== undefined, 'a loaded pen is a pad')
    pad.person(() => {
      if (shape === undefined) {
        client.store.put([shape_create(id, this.prng)])
      } else if (this.prng.chance(0.3)) {
        client.store.remove([id])
      } else {
        client.store.put([{ ...shape, x: this.prng.below(2000), y: this.prng.below(2000) }])
      }
    })
    this.stats.edits += 1
    this.trace(`edit ${client.name} ${id}`)
  }

  // Mostly one of the pool, which may not exist yet; sometimes any shape on the page, so the
  // person and the agent meet on the same records.
  private edit_target(client: SimulatedClient): TLShape['id'] {
    const pooled = `shape:s${this.prng.below(shapes_pool_count)}` as TLShape['id']
    if (!this.prng.chance(0.3)) return pooled
    const shapes = client.records().filter((record) => record.typeName === 'shape')
    const shape = shapes[this.prng.below(shapes.length + 1)]
    return shape === undefined ? pooled : (shape.id as TLShape['id'])
  }

  private fetch(): void {
    if (this.board === null) return
    this.trace('fetch')
    void this.board.image_get().then((result) => {
      try {
        this.fetch_check(result)
      } catch (error) {
        this.failure = error
      }
    })
  }

  // Fidelity: whatever a fetch returns describes the document as it is at that instant.
  private fetch_check(result: ImageResult): void {
    this.trace(`fetched ${result.kind}`)
    if (result.kind === 'stale') {
      this.stats.fetches_stale += 1
      return
    }
    assert(this.board !== null, 'only a running server answers a fetch')
    const state = this.board.document_state()
    if (result.kind === 'empty') {
      assert(state.shapes_count === 0, 'an empty answer means an empty board')
      this.stats.fetches_empty += 1
    } else {
      assert(state.shapes_count > 0, 'an image answer means a drawing exists')
      assert(image_hash(result.bytes) === state.hash, 'the image shows the current document')
      this.stats.fetches_image += 1
    }
  }

  // The end of the run.

  // What holds of the native scene whenever the board is up and nothing is being written.
  private native_check(): void {
    assert(this.board !== null, 'a running board is checked')
    const journal = journal_read(this.disk)
    assert(journal !== null && journal.pending === null, 'the journal has nothing pending')
    assert(journal.sequence_next - 1 === this.board.native.revision, 'disk and board agree')

    const tokens = new Set<number>()
    for (const record of this.board.shapes()) {
      const token = shape_token(record)
      if (token === null) continue
      assert(!tokens.has(token), `the edit that made ${record.id} was applied once`)
      tokens.add(token)
    }
  }

  // Each pen's history has come to rest and has seen the board's newest revision.
  private pads_check(): void {
    assert(this.board !== null, 'pens rest against a running board')
    const revision = this.board.native.revision
    const document = this.board.native_document_meta()
    const marker = native_marker_read(document)
    assert(revision === 0 || marker?.sequence === revision, 'the room names its newest revision')

    for (const pad of this.pads) {
      const flow = pad.flow()
      const name = pad.client.name
      assert(flow.phase.kind === 'idle', `${name} asks nothing of the board at rest`)
      assert(flow.queued.length === 0, `${name} has no tap left waiting`)
      assert(flow.timeline.seen === revision, `${name} has seen the newest revision`)
    }
  }

  private staged_opening_check(): void {
    const parts = this.prng.between(8, 12)
    const gap = this.prng.between(80, 120)
    for (const stalled of [false, true]) {
      let restarts = 0
      let whole = true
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
        { set: (value) => { whole = value } },
      )
      staged.watch(() => true)
      inner.status_set('online')
      inner.message_deliver({ type: 'connect', hydrationType: 'wipe_all', serverClock: 1, parts })
      staged.finish()
      const delivered = stalled ? 1 : parts
      const frames = Math.max(parts * gap + 10, gap + 610)
      for (let turn = 1; turn <= frames; turn += 1) {
        if (turn % gap === 0) {
          const part = turn / gap - 1
          if (part < delivered) {
            inner.message_deliver({
              type: 'custom',
              data: { part, diff: { [`shape:p${part}`]: ['put', {}] } },
            })
          }
        }
        turns.shift()?.()
      }
      assert(restarts === (stalled ? 1 : 0), 'Opening Progress: hurried batches reset idle timeout')
      assert(whole === !stalled, 'Opening Progress: flowing hurried opening completes')
      staged.close()
    }
  }

  private multiplayer_check(): void {
    assert(this.board !== null, 'a settled board checks multiplayer plain text')
    assert(plain_words_valid('hello \u{1f469}\u200d\u{1f4bb}'), 'plain words keep ZWJ emoji')
    assert(
      board_name_clean('Board \u{1f469}\u200d\u{1f4bb}', 80) !== null,
      'board names keep ZWJ emoji',
    )
    const now_ms = this.time.now_ms()
    const guest = { id: '0123456789abcdef', name: 'Guest' }
    for (const mark of ['\u061c', '\u200e', '\u200f', '\u202e', '\u2066']) {
      const hidden = `safe${mark}text`
      assert(board_name_clean(hidden, 80) === null, 'board names refuse every bidi control mark')
      assert(
        this.board.multiplayer.post_message('guest', guest.id, guest.name, hidden) === null,
        'guest chat refuses every bidi control mark',
      )
      const draft = this.board.multiplayer.draft_create({
        guest_id: guest.id,
        guest_name: guest.name,
        agent: 'Birch',
        text: hidden,
        shapes: [],
        now_ms,
      })
      assert(draft === 'invalid', 'guest draft refuses every bidi control mark')
      const raw_attached = {
        id: 'shape:guest_bidi',
        typeName: 'shape',
        meta: {},
        props: {
          richText: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: hidden }] }],
          },
        },
      }
      const attached = shape_as_guest(raw_attached, guest) as unknown as DocumentRecord
      const shape_draft = this.board.multiplayer.draft_create({
        guest_id: guest.id,
        guest_name: guest.name,
        agent: 'Birch',
        text: 'Please review',
        shapes: [attached],
        now_ms,
      })
      assert(shape_draft === 'invalid', 'guest draft refuses bidi control marks in attached shapes')
    }
  }

  private early_voice_check(): void {
    assert(this.board !== null, 'a settled board checks early voice watcher cap')
    const stops: (() => void)[] = []
    try {
      for (let i = 0; i < early_watchers_max; i += 1) {
        const stop = this.board.early.watch(() => {})
        assert(stop !== null, 'early voice admits watchers up to its cap')
        stops.push(stop)
      }
      assert(this.board.early.watch(() => {}) === null, 'full early voice refuses cleanly')
    } finally {
      for (const stop of stops) stop()
    }
    const after = this.board.early.watch(() => {})
    assert(after !== null, 'releasing early voice watchers restores capacity')
    after()
  }

  private answer_title_check(): void {
    const events = BoardEvents.open(new SimulatedDisk())
    const hash = 'f'.repeat(16)
    const marks = ['\u061c', '\u200e', '\u200f', '\u202e', '\u2066', '\u{e0041}']
    for (const [index, mark] of marks.entries()) {
      const rid = `00000000-0000-7000-8000-${(index + 1).toString(16).padStart(12, '0')}`
      const asked = events.queue('sketch_notify', hash, 1000 + index, rid, {
        request_id: rid,
        text: `Check ${mark}ask`,
      })
      assert(typeof asked !== 'string', 'simulated ask queues cleanly')
      events.poll()
      events.ack(rid, 'received')
      const ended = events.ack(rid, 'updated', `Title: Safe${mark}title\n\nFinished.`, {
        revision: 0,
        now_ms: 1001 + index,
      })
      assert(typeof ended !== 'string', 'simulated ask finishes cleanly')
      assert(ended.title === undefined, 'answer titles refuse bidi and tag marks')
      assert(!ask_title(ended).includes(mark), 'ask_title strips bidi and tag marks')
    }
    const emoji_id = '00000000-0000-7000-8000-0000000000ff'
    events.queue('sketch_notify', hash, 2000, emoji_id, { request_id: emoji_id, text: 'Go' })
    events.poll()
    events.ack(emoji_id, 'received')
    const ok = events.ack(emoji_id, 'updated', 'Title: Home \u{1f469}\u200d\u{1f4bb}\n\nDone.', {
      revision: 0,
      now_ms: 2001,
    })
    assert(
      typeof ok !== 'string' && ok.title === 'Home \u{1f469}\u200d\u{1f4bb}',
      'ZWJ titles kept',
    )
  }

  private packed_ink_check(): void {
    assert(this.board !== null, 'a settled board checks packed stroke validation')
    const read = this.board.native.scene_read()
    const bad = {
      id: 'shape:new-bad-ink',
      typeName: 'shape',
      type: 'draw',
      x: 0,
      y: 0,
      rotation: 0,
      index: 'a1',
      parentId: 'page:page',
      isLocked: false,
      opacity: 1,
      meta: {},
      props: {
        color: 'black',
        fill: 'none',
        dash: 'draw',
        size: 'm',
        segments: [{ type: 'free', path: 'A' }],
        isComplete: true,
        isClosed: false,
        isPen: true,
        scale: 1,
        scaleX: 1,
        scaleY: 1,
      },
    }
    const parsed = scene_request_parse({ adds: [bad], updates: [], deletes: [] })
    assert(parsed.ok, 'syntax check passes packed draw shape to schema validation')
    const outcome = this.board.native.edit(
      {
        request_id: 'sim-bad-packed-ink',
        base_sequence: read.base_sequence,
        request: parsed.request,
      },
      () => true,
    )
    assert(
      outcome.kind === 'rejected' && outcome.reason.includes('packed segment'),
      'native edit refuses malformed packed stroke paths',
    )
    const auth = record_authorize(
      { guest: null, prev: null, next: bad },
      {
        session: this.board.session,
        picture: () => null,
        video: () => null,
        record_get: () => undefined,
        guest_shapes_count: () => 0,
        canvas_records_count: () => 0,
      },
    )
    assert(auth.kind === 'refused', 'sync authorize refuses malformed packed stroke paths')
    for (const record of this.board.native.scene_read().records) record_plain(record)
  }

  private canonical_hash_check(): void {
    const raw = '{"id":"shape:proto","typeName":"shape","meta":{"__proto__":{"shown":%s}}}'
    const first = JSON.parse(raw.replace('%s', 'true')) as DocumentRecord
    const second = JSON.parse(raw.replace('%s', 'false')) as DocumentRecord
    assert(
      document_hash([first]) !== document_hash([second]),
      'document_hash keeps own __proto__ keys as data',
    )
    const page = 'page:deep'
    const chain: DocumentRecord[] = [{ id: page, typeName: 'page' }]
    let parent = page
    for (let depth = 0; depth < 65; depth += 1) {
      const id = `shape:g${depth}`
      chain.push({ id, typeName: 'shape', parentId: parent } as DocumentRecord)
      parent = id
    }
    const leaf = (x: number) =>
      ({ id: 'shape:leaf', typeName: 'shape', parentId: parent, x }) as DocumentRecord
    const before = page_hashes([...chain, leaf(1)]).get(page)
    const after = page_hashes([...chain, leaf(2)]).get(page)
    assert(
      before !== undefined && before !== after,
      'page_hashes follows groups nested past 64 deep',
    )
    const cycle = [
      { id: page, typeName: 'page' },
      { id: 'shape:ca', typeName: 'shape', parentId: 'shape:cb' },
      { id: 'shape:cb', typeName: 'shape', parentId: 'shape:ca' },
    ] as DocumentRecord[]
    assert(page_hashes(cycle).size === 0, 'page_hashes terminates on parent cycles')
  }

  // Undo, tapped on one pen until it ends: the walk back through the person's steps and the
  // agent's revisions together, which must leave everyone agreeing again.
  private async undo_walk(): Promise<void> {
    const pad = this.pads[this.prng.below(this.pads.length + 1)]
    for (let taps = 0; pad !== undefined && taps < undo_walk_taps_max; taps += 1) {
      if (!pad.tap('undo')) break
      this.stats.taps += 1
      this.trace(`walk ${pad.client.name} undo`)
      await this.run_for(undo_walk_tap_ms)
    }
    await this.settle()
  }

  private async settle(): Promise<void> {
    if (!this.recording) this.disk.revive()
    if (this.board === null) this.restart()
    this.connect_all()
    await this.run_for(settle_ms)
    assert(this.board !== null, 'the server stays up once faults stop')

    const state = this.board.document_state()
    for (const client of this.clients) {
      assert(client.loaded, `${client.name} loaded the document`)
      const records = client.records()
      assert(document_hash(records) === state.hash, `${client.name} converged with the server`)
      assert(shapes_count(records) === state.shapes_count, `${client.name} has the same shapes`)
    }
    assert(this.unsaved_since_ms === null, 'everything is saved once changes stop')
    assert(this.durable_hash === null || this.durable_hash === state.hash, 'disk converged')
    assert(this.pads.length === 2, 'both pens loaded the board')
    this.native_check()
    this.talker.check(this.board.takes)
    this.pads_check()
    this.staged_opening_check()
    this.multiplayer_check()
    this.answer_title_check()
    this.packed_ink_check()
    this.early_voice_check()
    this.canonical_hash_check()

    let result: ImageResult | null = null
    void this.board.image_get().then((settled) => {
      result = settled
    })
    await this.run_for(fetch_wait_ms_max + 1)
    const fetched = result as ImageResult | null
    assert(fetched !== null, 'a fetch settles within its wait')
    assert(fetched.kind !== 'stale', 'a fetch succeeds once faults stop')
    this.fetch_check(fetched)
  }

  private async uploader_reconnect_check(): Promise<void> {
    const time = new VirtualTime()
    const records: DocumentRecord[] = [{ id: 'shape:reconnect', typeName: 'shape' }]
    let succeeds = false
    let renders = 0
    let uploads = 0
    const uploader = drawing_uploader_create({
      time,
      records: () => records,
      render: () => {
        renders += 1
        const bytes = new Uint8Array([...png_signature, ...encode(document_hash(records))])
        return Promise.resolve(bytes)
      },
      upload: async () => {
        uploads += 1
        return succeeds
      },
    })
    const run = async (ms: number) => {
      const until = time.now_ms() + ms
      while (time.run_next(until)) await microtasks_drain()
      await microtasks_drain()
    }
    try {
      uploader.change_notify()
      await run(render_delay_ms + upload_retry_delay_ms * (upload_attempts_count_max + 1))
      assert(uploads === upload_attempts_count_max, 'offline uploads exhaust bounded retries')
      succeeds = true
      uploader.online_notify()
      await run(render_delay_ms + 10)
      assert(uploads === upload_attempts_count_max + 1, 'reconnect retries exhausted upload')
      const renders_after = renders
      uploader.online_notify()
      await run(render_delay_ms + 10)
      assert(renders === renders_after, 'reconnect skips re-render when upload is current')
    } finally {
      uploader.stop()
    }
  }

  private trace(event: string): void {
    const line = `${this.time.now_ms()} ${event}\n`
    // Set TRACE to print the run: the first place two traces differ is where to look.
    if (process.env.TRACE !== undefined) process.stdout.write(line)
    for (let index = 0; index < line.length; index += 1) {
      this.trace_hash = Math.imul(this.trace_hash ^ line.charCodeAt(index), 16777619)
    }
  }
}

function encode(text: string): number[] {
  return [...new TextEncoder().encode(text)]
}

function image_hash(bytes: Uint8Array): string {
  assert(png_signature.every((byte, index) => bytes[index] === byte), 'image is a PNG')
  return new TextDecoder().decode(bytes.subarray(png_signature.length))
}

function shape_create(id: TLShape['id'], prng: Prng): TLShape {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x: prng.below(2000),
    y: prng.below(2000),
    rotation: 0,
    index: 'a1',
    // The fixed first page of a fresh board. See `snapshot_empty` in the board.
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      w: 100, h: 100, geo: 'rectangle', color: 'black', labelColor: 'black', fill: 'none',
      dash: 'draw', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      growY: 0, url: '', scale: 1, flipX: false, flipY: false,
      richText: { type: 'doc', content: [] },
    },
  } as unknown as TLShape
}
