// The workflows on the host (shared/workflows.ts), kept in `workflows.state`, and the trigger
// reader that turns the board event stream into runs. A damaged file is kept to be looked at
// and never written over: the workflows answer that they cannot be read.
//
// A run starts once: it is written `starting` with its request id before its request is
// queued; after a crash it is queued again with the same id, and the board's replay returns
// the first receipt. The reader saves its cursor with the runs it decided, in one write.

import { assert } from '../shared/assert'
import { stream_entries_max } from '../shared/board_stream'
import {
  run_decide,
  run_refused,
  run_started,
  stream_consume,
  workflow_add,
  workflow_remove,
  workflow_retrigger,
  workflow_id_pattern,
  workflow_request_text,
  workflows_empty,
  workflows_state_bytes_max,
  workflows_state_valid,
  type Run,
  type Trigger,
  type WorkflowAddInput,
  type WorkflowChange,
  type WorkflowState,
} from '../shared/workflows'
import { board_id_pattern } from '../shared/board_session'
import type { BoardStream } from './board_stream'
import { state_file_read, state_file_write, type StateFile } from './state_file'
import type { Disk } from './storage'

const file: StateFile<WorkflowState> = {
  name: 'workflows.state',
  kind: 'workflows',
  bytes_max: workflows_state_bytes_max,
  valid: workflows_state_valid,
}

// What the host does for the workflows: queue a run's request on its board ('queued', or why
// not), open a board so its journal is noted, and give the time and fresh ids.
export type WorkflowPorts = {
  readonly start: (board: string, request_id: string, text: string) => 'queued' | string
  readonly open: (board: string) => void
  readonly now_ms: () => number
  readonly ids: () => { id: string; request_id: string }
}

export class Workflows {
  private state: WorkflowState | null = null
  private pumping = false
  private again = false

  constructor(
    private readonly disk: Disk,
    private readonly stream: BoardStream,
    private readonly ports: WorkflowPorts,
  ) {
    assert(typeof disk.write_atomic === 'function', 'the workflows write atomically')
    assert(typeof ports.start === 'function', 'the workflows can start a run')
  }

  read(): WorkflowState {
    if (this.state === null) this.state = state_file_read(this.disk, file) ?? workflows_empty()

    assert(workflows_state_valid(this.state), 'the workflows in memory are valid')
    return this.state
  }

  private save(next: WorkflowState): void {
    assert(next.version > this.read().version, 'a save moves the workflows on')
    assert(next.cursor >= this.read().cursor, 'the cursor never goes back')

    try {
      state_file_write(this.disk, file, next)
    } catch (error) {
      // A rename might already have happened: read the file again before the next change.
      this.state = null
      throw error
    }

    this.state = next
  }

  private commit(change: WorkflowChange): WorkflowChange {
    if (change.ok && change.state !== this.read()) this.save(change.state)

    assert(!change.ok || this.read() === change.state, 'a change is durable before it is told')
    return change
  }

  add(input: Omit<WorkflowAddInput, 'id'>): WorkflowChange {
    const { id } = this.ports.ids()
    assert(workflow_id_pattern.test(id), 'a workflow id is sixteen hex digits')
    assert(board_id_pattern.test(input.board), 'a workflow is added to a board')
    return this.commit(workflow_add(this.read(), { ...input, id }, this.ports.now_ms()))
  }

  retrigger(id: string, trigger: Trigger): WorkflowChange {
    assert(workflow_id_pattern.test(id), 'a workflow is named by its id')
    const change = this.commit(workflow_retrigger(this.read(), id, trigger))
    assert(!change.ok || change.workflow?.trigger === trigger, 'the trigger is the one asked')
    return change
  }

  remove(id: string): WorkflowChange {
    assert(workflow_id_pattern.test(id), 'a workflow is named by its id')
    const change = this.commit(workflow_remove(this.read(), id))
    assert(!change.ok || !this.read().workflows.some((w) => w.id === id), 'a removed one is gone')
    return change
  }

  // Play: one run for each key. Played again with the same key, it is the same run.
  play(workflow: string, key: string): WorkflowChange {
    assert(key.length > 0, 'Play names its key')
    assert(workflow_id_pattern.test(workflow), 'Play names a workflow by its id')
    const decision = { ...this.ports.ids(), workflow, cause: `play:${key}`, chain: [], input: null }
    const change = this.commit(run_decide(this.read(), decision, this.ports.now_ms()))

    if (!change.ok || change.run === undefined) return change

    this.starts()
    const run = this.read().runs.find((r) => r.id === change.run!.id)
    assert(run !== undefined, 'a run played is kept')
    return { ok: true, state: this.read(), run }
  }

  // Queues each run decided and not yet started. Its request id makes a second try a replay.
  private starts(): void {
    const waiting = this.read().runs.filter((r) => r.phase === 'starting')
    assert(waiting.length <= this.read().runs.length, 'only kept runs start')

    for (const run of waiting) this.start(run)

    const still = this.read().runs.filter((r) => r.phase === 'starting')
    assert(still.length <= waiting.length, 'starting decides nothing new')
  }

  private start(run: Run): void {
    assert(run.phase === 'starting', 'only a decided run is started')
    const workflow = this.read().workflows.find((w) => w.id === run.workflow)
    const now_ms = this.ports.now_ms()

    if (workflow === undefined) {
      this.save(run_refused(this.read(), run.id, 'The workflow was removed.', now_ms))
      return
    }

    const text = workflow_request_text(workflow, run.input)
    const queued = this.ports.start(run.board, run.request_id, text)
    const state = this.read()
    const now = state.runs.find((r) => r.id === run.id)

    // Queuing may have read the stream and moved this run on already.
    if (now === undefined || now.phase !== 'starting') return

    const next =
      queued === 'queued' ? run_started(state, run.id) : run_refused(state, run.id, queued, now_ms)
    this.save(next)
    assert(this.read().runs.find((r) => r.id === run.id)?.phase !== 'starting', 'a run moved on')
  }

  // Reads what the stream holds past the cursor, decides, and starts. Never runs inside itself:
  // a start that queues a request is noted by the stream, which asks again after.
  pump(): void {
    if (this.pumping) {
      this.again = true
      return
    }

    this.pumping = true

    try {
      for (let round = 0; round === 0 || this.again; round++) {
        assert(round <= stream_entries_max, 'a pump settles')
        this.again = false
        this.consume()
        this.starts()
      }

      assert(!this.again, 'a pump leaves nothing asked of it')
    } finally {
      this.pumping = false
    }
  }

  private consume(): void {
    const read = this.stream.after(this.read().cursor, stream_entries_max)

    if (read.gap) console.error('Workflows missed some of the board event stream; runs may wait.')

    if (read.entries.length === 0) return

    let state = this.read()
    assert(read.entries[0]!.seq > state.cursor, 'only what is past the cursor is read')

    for (const entry of read.entries) state = stream_consume(state, entry, this.ports.ids).state

    assert(state.cursor === read.entries.at(-1)!.seq, 'the cursor moves past what was read')
    this.save(state)
  }

  // After a start: each board with a run still open is opened, so an end noted in its journal
  // but not yet in the stream is caught up; then the reader goes on from its cursor.
  recover(): void {
    const open = this.read().runs.filter((r) => r.phase === 'started')
    assert(
      open.every((r) => r.outcome === null),
      'an open run has no outcome yet',
    )
    const boards = new Set(open.map((r) => r.board))

    for (const board of boards) this.ports.open(board)

    assert(boards.size <= open.length, 'a board is opened once')
    this.pump()
  }
}
