// The workflows as the host runs them: the board event stream opened, every board's journal
// noted, runs queued on their boards marked as the workflow's, a clock for schedules, and the
// flag asked before anything starts. Opened once, at the start with the flag on or at the
// route's first use.

import { assert } from '../shared/assert'
import { run_outcome_of } from '../shared/run_outcome'
import type { TimerHandle } from '../shared/time'
import { workflow_id_pattern } from '../shared/workflows'
import { request_id_pattern } from '../shared/whiteboard'
import { zone_local } from '../shared/workflow_schedule'
import type { BoardMember } from '../shared/board_member'
import type { Run, Workflow } from '../shared/workflows'
import type { BoardRegistry } from './board_registry'
import {
  workflow_agent_default,
  workflow_agent_launch,
  workflow_agent_warm,
  workflow_thinking_default,
} from './http_agents'
import { StorageError } from './storage'
import { Workflows, type JournalRead } from './workflow_store'

// How often the clock looks for a schedule due. A run starts within this of its time.
export const workflows_tick_ms = 30_000

assert(workflows_tick_ms < 60_000, 'a schedule fires within the minute it names')

export class WorkflowHost {
  readonly workflows: Workflows
  private timer: TimerHandle | null = null
  private closed = false

  constructor(private readonly registry: BoardRegistry) {
    registry.stream.open(registry.now_ms())
    this.workflows = new Workflows(registry.environment_disk(), registry.stream, {
      start: (run, workflow, text, held_for) => this.queue(run, workflow, text, held_for),
      launch: (run, thinking) => workflow_agent_launch(run.board, thinking, run.request_id),
      warm: (_run, thinking) => workflow_agent_warm(thinking),
      lost: (board, request_id, member) => this.lost(board, request_id, member),
      agent_default: workflow_agent_default,
      stop: (board, request_id) => this.stop(board, request_id),
      journal: (board, request_id) => this.journal(board, request_id),
      renamed: (board, id, to) => this.renamed(board, id, to),
      open: (board) => void registry.board(board),
      members: (board) => registry.members(board).map((member) => member.id),
      on: () => registry.workflows_on(),
      now_ms: () => registry.now_ms(),
      elapsed_ms: () => registry.clock().elapsed_ms(),
      zone: zone_local,
      ids: () => ({ id: registry.id_create(), request_id: registry.run_request_id() }),
      saved: () => registry.news.ring(),
    })
    this.workflows.read()
    const listening = registry.stream.listen(() => queueMicrotask(() => this.pump()))
    assert(listening !== null, 'the workflows hear the stream')

    for (const [id, board] of registry.boards_open()) {
      registry.stream_note(id, board.events.chat().events)
    }

    this.workflows.recover()
    this.tick_later()
    void this.thinking_fill()
    assert(registry.stream.opened(), 'the stream is open with the workflows')
  }

  // Workflows kept from before each had a model get the default, once its program says which.
  private async thinking_fill(): Promise<void> {
    const thinking = await workflow_thinking_default()

    if (this.closed || thinking === null) return

    assert(thinking.effort === null, 'the default thinks at its usual level')

    try {
      this.workflows.thinking_fill(thinking)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} Workflows without a model keep the default agent's own.`)
    }
  }

  close(): void {
    assert(this.timer === null || !this.closed, 'a host is closed once')
    this.closed = true

    if (this.timer !== null) this.registry.clock().timeout_clear(this.timer)

    this.timer = null
    assert(this.timer === null, 'a closed host keeps no timer')
  }

  private tick_later(): void {
    assert(!this.closed, 'a closed host sets no timer')
    this.timer = this.registry.clock().timeout_set(() => {
      this.timer = null
      this.pump()

      if (!this.closed) this.tick_later()
    }, workflows_tick_ms)
    assert(this.timer !== null, 'the clock is set')
  }

  private pump(): void {
    assert(this.timer === null || !this.closed, 'a closed host keeps no timer')

    if (this.closed) return

    assert(this.registry.stream.opened(), 'the stream stays open while the host pumps')

    try {
      this.workflows.pump()
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} Workflows wait for the next change.`)
    }
  }

  // A run's request, in words alone, marked as the workflow's so the chat names it, not the
  // person, and held for the agent started for it: no other agent of the board takes it.
  private queue(run: Run, workflow: Workflow, text: string, held_for: BoardMember): string {
    assert(run.board === workflow.board, 'a run is queued on its workflow board')
    const members = this.registry.members(run.board)
    assert(members.some((m) => m.id === held_for.id), 'held for one of its members')
    const lookup = this.registry.board(run.board)

    if (lookup.kind !== 'board') return 'The board of this workflow is gone.'

    assert(text.length > 0 && workflow.name.length > 0, 'a run asks something, by name')
    const mark = { id: workflow.id, name: workflow.name }
    const request = {
      request_id: run.request_id,
      text,
      include_sketch: false,
      workflow: mark,
      held_for,
    }
    const result = lookup.board.queue_event(null, request)

    if (typeof result === 'string') return `The board refused the run (${result}).`

    assert(result.request_id === run.request_id, 'the run is queued by its own id')
    this.workflows.queued(run.id, result.id)

    // Queued before, held for another agent: this one does not take it.
    if (result.held_for?.id !== held_for.id) return 'The run was taken already.'

    if (result.unpolled) this.registry.requests_ready(run.board)

    return 'queued'
  }

  private renamed(board: string, id: string, to: string): void {
    assert(workflow_id_pattern.test(id), 'a renamed workflow is named by its id')
    const lookup = this.registry.board(board)

    if (lookup.kind !== 'board') return

    const events = this.workflows
      .read()
      .runs.filter((one) => one.workflow === id)
      .flatMap((one) => (one.event_id === undefined ? [] : [one.event_id]))

    lookup.board.events.workflow_renamed(id, events, to)
  }

  private lost(board: string, request_id: string, member: string): void {
    assert(request_id_pattern.test(request_id), 'a lost agent names its run request')
    assert(member.length > 0, 'a lost agent is a member of its board')
    const lookup = this.registry.board(board)

    if (lookup.kind !== 'board') return

    if (this.registry.agent_lost(board, member)) return

    const rest = this.registry.members(board).filter((m) => m.id !== member)
    lookup.board.events.reconcile(rest)
  }

  private stop(board: string, request_id: string): void {
    assert(request_id_pattern.test(request_id), 'a stop names the request of its run')
    const lookup = this.registry.board(board)

    if (lookup.kind !== 'board') return

    const event = lookup.board.events.chat().events.find((e) => e.request_id === request_id)

    if (event !== undefined) lookup.board.event_stop(event.id)

    assert(event === undefined || event.request_id === request_id, 'the run stops its own')
  }

  private journal(board: string, request_id: string): JournalRead {
    assert(request_id_pattern.test(request_id), 'a journal is read for a request')
    const lookup = this.registry.board(board)

    if (lookup.kind !== 'board') return 'missing'

    const event = lookup.board.events.chat().events.find((e) => e.request_id === request_id)

    if (event === undefined) return 'missing'

    const outcome = run_outcome_of(event, this.registry.now_ms())
    assert(outcome === null || outcome.ended_at_ms >= 0, 'an end read is placed in time')
    return outcome ?? 'open'
  }
}
