import { model_pattern } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { board_id_pattern, board_name_saved } from '../shared/board_session'
import { title_saved } from '../shared/agent_marks'
import { stream_entries_max } from '../shared/board_stream'
import type { RunOutcome } from '../shared/run_outcome'
import { request_id_pattern, request_text_clean, stopped_message } from '../shared/whiteboard'
import {
  run_decide,
  run_end,
  run_refused,
  run_started,
  schedule_fire,
  stream_consume,
  type Decisions,
} from '../shared/workflow_runs'
import type { Schedule, ScheduleDate } from '../shared/workflow_schedule'
import {
  schedule_after,
  schedule_done_open,
  schedule_minutes,
  schedule_times,
  type ScheduleTimes,
  type Weekday,
  type ZoneOffset,
} from '../shared/workflow_schedule'
import {
  workflow_add,
  workflow_change,
  workflow_chat_add,
  workflow_chats_max,
  workflow_done,
  workflow_done_clean,
  workflow_id_pattern,
  workflow_name_clean,
  event_id_pattern,
  workflow_recipe_clean,
  workflow_remove,
  workflow_request_text,
  workflow_runs_max,
  workflow_same_model,
  workflows_board_removed,
  workflows_empty,
  workflows_restored,
  workflows_state_bytes_max,
  workflows_state_valid,
  workflow_thinking_valid,
  type Run,
  type RunBy,
  type Workflow,
  type WorkflowChange,
  type WorkflowState,
  type WorkflowThinking,
} from '../shared/workflows'
import type { BoardMember } from '../shared/board_member'
import type { BoardStream } from './board_stream'
import { state_file_read, state_file_write, type StateFile } from './state_file'
import { StorageError, type Disk } from './storage'

function saved_label(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const saved = board_name_saved(value, 64)
  return saved === null || saved.length === 0 ? null : saved
}

function outcome_saved(outcome: Record<string, unknown>): Record<string, unknown> {
  const cleaned = { ...outcome }
  if (typeof outcome.output === 'string') cleaned.output = request_text_clean(outcome.output)
  if (typeof outcome.title === 'string') cleaned.title = title_saved(outcome.title)
  const steps = outcome.steps
  if (
    Array.isArray(steps) &&
    steps.every(
      (step) =>
        step !== null && typeof step === 'object' && typeof (step as { text?: unknown }).text ===
        'string',
    )
  ) {
    const kept = steps.map((step) => {
      const text = (step as { text: string }).text
      const clean = request_text_clean(text)
      return clean === text ? step : { ...step, text: clean }
    })
    cleaned.steps = kept.every((step) => (step as { text: string }).text.trim() !== '') ? kept : []
  }
  return cleaned
}

function run_stored_clean(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value

  const run = value as Partial<Run>
  const cleaned: Record<string, unknown> = { ...run }
  const outcome = run.outcome as Record<string, unknown> | null | undefined
  if (outcome !== null && outcome !== undefined && typeof outcome === 'object') {
    cleaned.outcome = outcome_saved(outcome)
  }
  const by = run.by as { kind?: unknown; name?: unknown } | null | undefined
  if (by !== null && typeof by === 'object' && !Array.isArray(by) && by.kind === 'agent') {
    cleaned.by = { kind: 'agent', name: saved_label(by.name) ?? 'Hidden name removed.' }
  }
  if (typeof run.agent === 'string') {
    const agent = saved_label(run.agent)
    if (agent === null) delete cleaned.agent
    else cleaned.agent = agent
  }
  assert(cleaned.id === run.id, 'cleaning keeps the run id')
  assert(cleaned.request_id === run.request_id, 'cleaning keeps the run request')
  return cleaned
}

function workflow_stored_clean(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value

  const workflow = value as Partial<Workflow>
  const cleaned: Record<string, unknown> = { ...workflow }
  if (typeof workflow.name === 'string') {
    cleaned.name = workflow_name_clean(request_text_clean(workflow.name)) ?? 'Hidden name removed.'
  }
  if (typeof workflow.recipe === 'string') {
    cleaned.recipe =
      workflow_recipe_clean(request_text_clean(workflow.recipe)) ?? 'Hidden recipe removed.'
  }
  if (typeof workflow.done_means === 'string') {
    cleaned.done_means =
      workflow_done_clean(request_text_clean(workflow.done_means)) ?? 'Hidden text removed.'
  }

  if (Array.isArray(workflow.chats)) {
    const chats: string[] = []
    for (const chat of workflow.chats) {
      const saved = saved_label(chat)
      if (saved !== null && !chats.includes(saved)) chats.push(saved)
    }
    assert(chats.length <= workflow.chats.length, 'cleaning only drops chats')
    cleaned.chats = chats.slice(-workflow_chats_max)
  }
  for (const key of ['thinking', 'fallback'] as const) {
    const thinking = workflow[key]
    if (thinking === null || thinking === undefined || typeof thinking.agent !== 'string') {
      continue
    }
    const agent = saved_label(thinking.agent)
    cleaned[key] = agent === null ? null : { ...thinking, agent }
  }
  if (
    cleaned.thinking !== undefined &&
    cleaned.thinking !== null &&
    cleaned.fallback !== undefined &&
    cleaned.fallback !== null &&
    workflow_same_model(
      cleaned.thinking as WorkflowThinking,
      cleaned.fallback as WorkflowThinking,
    )
  ) {
    cleaned.fallback = null
  }

  const schedule = workflow.schedule
  const done = schedule?.done
  if (schedule && done && typeof done.why === 'string') {
    cleaned.schedule = {
      ...schedule,
      done: {
        ...done,
        why: workflow_done_clean(request_text_clean(done.why)) ?? 'Hidden text removed.',
      },
    }
  }

  assert(cleaned.id === workflow.id, 'cleaning keeps the workflow id')
  assert(cleaned.created_at_ms === workflow.created_at_ms, 'cleaning keeps its creation time')
  return cleaned
}

function workflows_stored_clean(value: unknown): unknown {
  const restored = workflows_restored(value)
  if (restored === null || typeof restored !== 'object' || Array.isArray(restored)) {
    return restored
  }

  const state = restored as Partial<WorkflowState>
  const cleaned = {
    ...state,
    ...(Array.isArray(state.workflows)
      ? { workflows: state.workflows.map(workflow_stored_clean) }
      : {}),
    ...(Array.isArray(state.runs) ? { runs: state.runs.map(run_stored_clean) } : {}),
  }
  assert(cleaned.cursor === state.cursor, 'cleaning keeps the stream cursor')
  assert(cleaned.version === state.version, 'cleaning keeps the version')
  return cleaned
}

const file: StateFile<WorkflowState> = {
  name: 'workflows.state',
  kind: 'workflows',
  bytes_max: workflows_state_bytes_max,
  valid: workflows_state_valid,
  clean: workflows_stored_clean,
}

export type ScheduleAsked = ScheduleTimes & {
  readonly days: readonly Weekday[]
  readonly from: ScheduleDate | null
  readonly until: ScheduleDate | null
  readonly on: boolean

  readonly done?: boolean
}

export type WorkflowAsked = {
  readonly name: string
  readonly board: string
  readonly recipe: string
  readonly schedule: ScheduleAsked | null
  readonly thinking?: WorkflowThinking | null
  readonly fallback?: WorkflowThinking | null
  readonly done_means?: string
  readonly request_key?: string
}

export type WorkflowEditAsked = {
  readonly name?: string
  readonly recipe?: string
  readonly schedule?: ScheduleAsked
  readonly scheduled?: boolean
  readonly thinking?: WorkflowThinking | null
  readonly fallback?: WorkflowThinking | null
  readonly done_means?: string
}

export const model_always = 'A workflow always has a model.'

export const workflow_take_ms = 120_000

export type JournalRead = RunOutcome | 'open' | 'missing'

export type WorkflowPorts = {
  readonly start: (run: Run, workflow: Workflow, text: string, held_for: BoardMember) => string
  readonly launch: (
    run: Run,
    thinking: WorkflowThinking | null,
  ) => string | { readonly said: string; readonly ended?: Promise<void> }
  readonly warm?: (
    run: Run,
    thinking: WorkflowThinking | null,
  ) => void | Promise<void>
  readonly lost?: (board: string, request_id: string, member: string) => void
  readonly agent_default: () => string | null
  readonly stop: (board: string, request_id: string) => void
  readonly journal: (board: string, request_id: string) => JournalRead
  readonly renamed?: (board: string, id: string, to: string) => void
  readonly open: (board: string) => void
  readonly members?: (board: string) => readonly string[]
  readonly on: () => boolean
  readonly now_ms: () => number
  readonly elapsed_ms?: () => number
  readonly zone: ZoneOffset
  readonly ids: () => { id: string; request_id: string }

  readonly saved?: () => void
}

export function workflows_read(disk: Disk): WorkflowState {
  const state = state_file_read(disk, file) ?? workflows_empty()
  assert(workflows_state_valid(state), 'the workflows read are valid')
  assert(
    state.runs.every((r) => r.phase !== 'ended' || r.outcome !== null),
    'ends have outcomes',
  )
  return state
}

export function workflows_run_open(disk: Disk, board: string, request_id: string): boolean {
  assert(board_id_pattern.test(board), 'a held run is on a board named by its id')
  assert(request_id_pattern.test(request_id), 'a held run names its request')

  if (disk.read(file.name) === null) return false

  try {
    return workflows_read(disk).runs.some(
      (run) => run.board === board && run.request_id === request_id && run.phase !== 'ended',
    )
  } catch (error) {
    if (!(error instanceof StorageError)) throw error

    console.error(`${error.message} A request of an open run may leave the journal.`)
    return false
  }
}

export function workflows_board_remove(disk: Disk, board: string): void {
  assert(board_id_pattern.test(board), 'a board removed is named by its id')

  if (disk.read(file.name) === null) return

  const state = workflows_read(disk)
  const next = workflows_board_removed(state, board)

  if (next !== state) state_file_write(disk, file, next)

  assert(!next.workflows.some((w) => w.board === board), 'the board has no workflow left')
}

export class Workflows {
  private state: WorkflowState | null = null
  private pumping = false
  private again = false

  private readonly launched = new Map<
    string,
    {
      readonly at_ms: number
      readonly attempt: 0 | 1
      readonly agent: string | null

      readonly model: string | null
      readonly key?: string
      readonly ended?: Promise<void>

      readonly started: number
      readonly asked: number
      readonly before: readonly string[] | undefined
      readonly primary_why?: string
    }
  >()

  constructor(
    private readonly disk: Disk,
    private readonly stream: BoardStream,
    private readonly ports: WorkflowPorts,
  ) {
    assert(typeof disk.write_atomic === 'function', 'the workflows write atomically')
    assert(typeof ports.start === 'function', 'the workflows can start a run')
  }

  read(): WorkflowState {
    if (this.state === null) this.state = workflows_read(this.disk)

    assert(workflows_state_valid(this.state), 'the workflows in memory are valid')
    assert(this.state.version >= 0 && this.state.cursor >= 0, 'counts never go below nothing')
    return this.state
  }

  forget(): void {
    assert(!this.pumping, 'the workflows are not read again while they run')
    this.state = null
  }

  private save(next: WorkflowState): void {
    const prior = this.read()
    assert(next.version > prior.version, 'a save moves the workflows on')
    assert(
      next.cursor >= prior.cursor || next.stream_epoch !== prior.stream_epoch,
      'the cursor only goes back when the stream begins again',
    )

    try {
      state_file_write(this.disk, file, next)
    } catch (error) {
      this.state = null
      throw error
    }

    this.state = next
    this.ports.saved?.()
  }

  private commit<T extends WorkflowChange>(change: T): T {
    assert(change.ok || change.message.endsWith('.'), 'a refusal says why in a sentence')

    if (change.ok && change.state !== this.read()) this.save(change.state)

    assert(!change.ok || this.read() === change.state, 'a change is durable before it is told')
    return change
  }

  private schedule_of(asked: ScheduleAsked | null): Schedule | null {
    if (asked === null) return null

    const now_ms = this.ports.now_ms()
    const minutes = schedule_minutes(asked)
    const due_ms = schedule_after(asked.days, minutes, now_ms, this.ports.zone)
    assert(due_ms > now_ms, 'a schedule is first due after now')
    assert(asked.days.length > 0, 'a schedule names its days')
    const { days, from, until, on } = asked
    const done = asked.done === true ? { done: schedule_done_open } : {}
    return { days, ...schedule_times(minutes), due_ms, on, from, until, ...done }
  }

  private schedule_edit(id: string, edit: WorkflowEditAsked): Schedule | undefined | null {
    const prior = this.read().workflows.find((w) => w.id === id)?.schedule ?? null
    assert(edit.schedule === undefined || edit.schedule.days.length > 0, 'settings name days')

    if (edit.schedule !== undefined) {
      return this.schedule_of({ ...edit.schedule, on: edit.scheduled ?? edit.schedule.on })
    }

    if (edit.scheduled === undefined) return undefined

    if (prior === null) return edit.scheduled ? null : undefined

    assert(prior.days.length > 0, 'a schedule kept has its days')

    if (edit.scheduled === prior.on) return prior

    if (!edit.scheduled) return { ...prior, on: false }

    return this.schedule_of({ ...prior, on: true, done: prior.done !== undefined })
  }

  add(input: WorkflowAsked) {
    const { id } = this.ports.ids()
    assert(workflow_id_pattern.test(id), 'a workflow id is sixteen hex digits')
    assert(board_id_pattern.test(input.board), 'a workflow is added to a board')
    const added = { ...input, id, schedule: this.schedule_of(input.schedule) }
    return this.commit(workflow_add(this.read(), added, this.ports.now_ms()))
  }

  change(id: string, edit: WorkflowEditAsked) {
    assert(workflow_id_pattern.test(id), 'a workflow is named by its id')
    const prior = this.read().workflows.find((w) => w.id === id) ?? null

    if (prior === null) {
      return { ok: false as const, code: 'not_found' as const, message: 'No such workflow.' }
    }

    const schedule = this.schedule_edit(id, edit)

    if (schedule === null) {
      return { ok: false as const, code: 'invalid' as const, message: 'Give it a schedule first.' }
    }

    if (edit.thinking === null) {
      return { ok: false as const, code: 'invalid' as const, message: model_always }
    }

    const clean = (value: string | undefined) =>
      value === undefined ? undefined : request_text_clean(value)
    const words = {
      name: clean(edit.name),
      recipe: clean(edit.recipe),
      done_means: clean(edit.done_means),
      thinking: edit.thinking,
      fallback: edit.fallback,
    }
    const change = workflow_change(this.read(), id, { ...words, schedule })

    if (change.ok && change.workflow !== undefined && change.workflow.name !== prior.name) {
      this.ports.renamed?.(prior.board, id, change.workflow.name)
    }

    const changed = this.commit(change)
    assert(!changed.ok || changed.workflow?.id === id, 'the workflow changed is the one asked')
    return changed
  }

  queued(run_id: string, event_id: string): void {
    assert(event_id_pattern.test(event_id), 'a queued run names its receipt')
    const run = this.read().runs.find((r) => r.id === run_id)

    if (run === undefined || run.event_id === event_id) return

    const state = this.read()
    this.save({
      ...state,
      version: state.version + 1,
      runs: state.runs.map((r) => (r.id === run_id ? { ...r, event_id } : r)),
    })
    assert(
      this.read().runs.find((r) => r.id === run_id)?.event_id === event_id,
      'the receipt is kept with the run',
    )
  }

  done(id: string, why: string): WorkflowChange {
    assert(workflow_id_pattern.test(id), 'a workflow is named by its id')
    assert(why.length > 0, 'a workflow done says why')
    const change = this.commit(workflow_done(this.read(), id, why, this.ports.now_ms()))
    assert(!change.ok || change.workflow?.id === id, 'the workflow done is the one named')
    return change
  }

  thinking_fill(thinking: WorkflowThinking): number {
    assert(workflow_thinking_valid(thinking), 'the default is a whole model')
    const state = this.read()
    const bare = state.workflows.filter((w) => !w.thinking)

    if (bare.length === 0) return 0

    const workflows = state.workflows.map((w) => {
      if (w.thinking) return w
      if (workflow_same_model(w.fallback, thinking)) {
        return { ...w, thinking, fallback: null }
      }
      return { ...w, thinking }
    })
    this.save({ ...state, version: state.version + 1, workflows })
    assert(this.read().workflows.every((w) => w.thinking), 'every workflow has a model')
    return bare.length
  }

  chat_add(id: string, chat: string): WorkflowChange {
    assert(workflow_id_pattern.test(id), 'a workflow is named by its id')
    const change = this.commit(workflow_chat_add(this.read(), id, chat))
    assert(!change.ok || change.workflow?.id === id, 'the workflow kept is the one named')
    return change
  }

  remove(id: string): WorkflowChange {
    assert(workflow_id_pattern.test(id), 'a workflow is named by its id')
    const change = this.commit(workflow_remove(this.read(), id))
    assert(!change.ok || !this.read().workflows.some((w) => w.id === id), 'a removed one is gone')
    return change
  }

  play(workflow: string, key: string, by: RunBy): WorkflowChange {
    assert(key.length > 0, 'Play names its key')
    assert(workflow_id_pattern.test(workflow), 'Play names a workflow by its id')
    assert(by.kind !== 'schedule', 'a play is by the person or an agent')
    const decision = { ...this.ports.ids(), workflow, cause: `play:${key}`, by }
    const change = this.commit(run_decide(this.read(), decision, this.ports.now_ms()))

    if (!change.ok || change.run === undefined) return change

    this.starts()
    const run = this.read().runs.find((r) => r.id === change.run!.id)
    assert(run !== undefined, 'a run played is kept')
    return { ok: true, state: this.read(), run }
  }

  stop(run_id: string): Run | 'not_found' | 'ended' {
    assert(workflow_id_pattern.test(run_id), 'a run is named by its id')
    const run = this.read().runs.find((r) => r.id === run_id)

    if (run === undefined) return 'not_found'

    if (run.phase === 'ended') return 'ended'

    assert(request_id_pattern.test(run.request_id), 'a run stopped has its request')

    this.ports.stop(run.board, run.request_id)

    if (run.phase === 'started') return run

    const outcome: RunOutcome = {
      outcome: 'stopped',
      title: null,
      output: stopped_message,
      steps: [],
      ended_at_ms: this.ports.now_ms(),
    }
    this.launched.delete(run.id)
    this.save(run_end(this.read(), run.id, outcome))
    const ended = this.read().runs.find((r) => r.id === run_id)
    assert(ended !== undefined && ended.phase === 'ended', 'the run stopped has ended')
    return ended
  }

  private starts(): void {
    if (!this.ports.on()) return

    const waiting = this.read().runs.filter((r) => r.phase === 'starting')
    assert(waiting.length <= workflow_runs_max, 'what waits to start is bounded')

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

    this.start_own(run, workflow.thinking ?? null, workflow.fallback ?? null)
    assert(this.read().runs.length > 0, 'a run started is kept')
  }

  private launch_agent(
    run: Run,
    thinking: WorkflowThinking | null,
    attempt: 0 | 1,
    then: (launched: string) => void,
  ): void {
    assert(run.phase === 'starting', 'only a decided run is launched')
    assert(attempt === 0 || attempt === 1, 'an attempt is the first or its fallback')
    const launch = () => {
      if (this.launched.get(run.id)?.attempt !== attempt) return

      const launched = this.ports.launch(run, thinking)

      if (typeof launched === 'string') {
        then(launched)
        return
      }

      assert(launched.said.length > 0, 'a launch says what became of it')
      const active = this.launched.get(run.id)

      if (active !== undefined && launched.ended !== undefined) {
        this.launched.set(run.id, { ...active, ended: launched.ended })
      }

      then(launched.said)
    }
    const warm = this.ports.warm?.(run, thinking)

    if (warm instanceof Promise) {
      void warm.then(launch, launch)
    } else {
      launch()
    }
  }

  private began(run_id: string, launched: string, board: string): void {
    const begun = this.launched.get(run_id)

    if (begun === undefined) return

    const members = this.ports.members?.(board)
    const before =
      members === undefined
        ? begun.before
        : [...new Set([...(begun.before ?? []), ...members])]
    const rest = launched.startsWith('launched:') ? launched.slice('launched:'.length) : ''
    const split = rest.indexOf(':')
    const model = launched.startsWith('launched:')
      ? ((split < 0 ? rest : rest.slice(0, split)) || null)
      : begun.model
    const key = split < 0 ? begun.key : rest.slice(split + 1) || begun.key
    this.launched.set(run_id, {
      ...begun,
      started: begun.started + 1,
      model,
      ...(before === undefined ? {} : { before }),
      ...(key === undefined ? {} : { key }),
    })
  }

  private launch_fallback(
    run: Run,
    fallback: WorkflowThinking | null,
    primary_why: string,
    now_ms: number,
  ): void {
    assert(primary_why.length > 0, 'a fallback follows a primary refusal')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a fallback is placed in time')
    const elapsed_ms = this.ports.elapsed_ms?.() ?? now_ms
    const now = this.read().runs.find((r) => r.id === run.id)

    if (now?.phase !== 'starting') {
      this.launched.delete(run.id)
      return
    }

    if (fallback === null) {
      this.launched.delete(run.id)
      this.save(run_refused(this.read(), run.id, primary_why, now_ms))
      return
    }

    assert(workflow_thinking_valid(fallback), 'a fallback launched is a whole model')
    const prior = this.launched.get(run.id)
    assert(prior !== undefined, 'a fallback follows an attempt')
    this.launched.set(run.id, {
      at_ms: elapsed_ms,
      attempt: 1,
      agent: fallback.agent,
      model: fallback.model,
      started: prior.started,
      asked: prior.asked,
      before: this.ports.members?.(run.board),
      primary_why,
    })
    this.launch_agent(
      run,
      fallback,
      1,
      (launched) => {
        if (this.launched.get(run.id)?.attempt !== 1) return

        assert(launched.length > 0, 'a launch says what became of it')
        if (launched === 'launched' || launched.startsWith('launched:')) {
          this.began(run.id, launched, run.board)
          return
        }

        this.launched.delete(run.id)
        const after = this.read().runs.find((r) => r.id === run.id)

        if (after?.phase !== 'starting') return

        const why = `${primary_why} Fallback failed: ${launched}`
        this.save(run_refused(this.read(), run.id, why, now_ms))
      },
    )
  }

  private start_own(
    run: Run,
    thinking: WorkflowThinking | null,
    fallback: WorkflowThinking | null,
  ): void {
    assert(run.phase === 'starting', 'only a decided run gets an agent')
    const now_ms = this.ports.now_ms()
    const elapsed_ms = this.ports.elapsed_ms?.() ?? now_ms

    if (this.ports.journal(run.board, run.request_id) !== 'missing') {
      this.launched.delete(run.id)
      this.ports.open(run.board)
      const agent = this.stream.taker(run.board, run.request_id)
      return this.save(run_started(this.read(), run.id, agent ?? undefined))
    }

    const active = this.launched.get(run.id)

    if (active === undefined) {
      const agent = thinking?.agent ?? this.ports.agent_default()
      this.launched.set(run.id, {
        at_ms: elapsed_ms,
        attempt: 0,
        agent,
        model: thinking?.model ?? null,
        started: 0,
        asked: 0,
        before: this.ports.members?.(run.board),
      })
      this.launch_agent(
        run,
        thinking,
        0,
        (launched) => {
          if (this.launched.get(run.id)?.attempt !== 0) return

          assert(launched.length > 0, 'a launch says what became of it')
          if (launched === 'launched' || launched.startsWith('launched:')) {
            this.began(run.id, launched, run.board)
            return
          }

          this.launch_fallback(run, fallback, launched, now_ms)
        },
      )
      return
    }

    assert(active.at_ms <= elapsed_ms, 'an agent was started in the past')

    if (elapsed_ms - active.at_ms < workflow_take_ms) return

    this.expire(run, active, fallback, now_ms)
  }

  private expire(
    run: Run,
    active: { readonly attempt: 0 | 1; readonly primary_why?: string },
    fallback: WorkflowThinking | null,
    now_ms: number,
  ): void {
    assert(run.phase === 'starting', 'only a starting run expires')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a deadline is placed in time')
    assert(fallback === null || workflow_thinking_valid(fallback), 'a fallback is a whole model')

    if (active.attempt === 0 && fallback !== null) {
      this.launch_fallback(run, fallback, 'No primary agent took the run in time.', now_ms)
      return
    }

    this.launched.delete(run.id)

    const why =
      active.attempt === 1 && active.primary_why
        ? `${active.primary_why} Fallback agent did not take the run in time.`
        : 'No agent took the run in time.'
    this.save(run_refused(this.read(), run.id, why, now_ms))
  }

  private take_again(run: Run, workflow: Workflow, member: BoardMember): 'taken' | 'refused' {
    assert(run.phase === 'started', 'only a started run is taken again')

    if (run.agent !== member.label || this.ports.journal(run.board, run.request_id) !== 'open') {
      return 'refused'
    }

    const text = workflow_request_text(workflow)
    const replay = this.ports.start(run, workflow, text, member)
    assert(replay.length > 0, 'a replay says whether the request was queued')
    return replay === 'queued' ? 'taken' : 'refused'
  }

  take(
    request_id: string,
    member: BoardMember,
    agent: string,
    model?: string | null,
    key?: string,
  ): 'taken' | 'refused' {
    assert(request_id_pattern.test(request_id), 'a run is taken by its request id')
    assert(member.id.length > 0 && agent.length > 0, 'a run is taken by a member, of an agent')
    assert(
      model === undefined || model === null || model_pattern.test(model),
      'a model told names one',
    )
    if (!this.ports.on()) return 'refused'
    const run = this.read().runs.find((r) => r.request_id === request_id)
    const workflow = this.read().workflows.find((w) => w.id === run?.workflow)

    if (run?.phase === 'started' && workflow) return this.take_again(run, workflow, member)
    if (run?.phase !== 'starting' || workflow === undefined) return 'refused'

    const active = this.launched.get(run.id)
    const ended = active?.ended
    if (active !== undefined) {
      const elapsed_ms = this.ports.elapsed_ms?.() ?? this.ports.now_ms()
      assert(active.at_ms <= elapsed_ms, 'an agent was started in the past')

      if (elapsed_ms - active.at_ms >= workflow_take_ms) {
        this.expire(run, active, workflow.fallback ?? null, this.ports.now_ms())
        return 'refused'
      }
    }
    if (active?.key !== undefined && active.key !== key) return 'refused'

    if (active?.before?.includes(member.id) === true) return 'refused'
    if (active !== undefined) {
      if (model !== undefined) {
        if (model !== active.model) return 'refused'
      } else {
        const asked = active.asked + 1
        this.launched.set(run.id, { ...active, asked })

        if (asked < active.started) return 'refused'
      }
    }

    const expected =
      active !== undefined
        ? active.agent
        : (workflow.thinking?.agent ?? this.ports.agent_default())

    if (expected !== agent) return 'refused'
    const text = workflow_request_text(workflow)
    const queued = this.ports.start(run, workflow, text, member)
    const now = this.read().runs.find((r) => r.id === run.id)
    this.launched.delete(run.id)
    if (now?.phase !== 'starting') return 'refused'

    const ok = queued === 'queued'
    const now_ms = this.ports.now_ms()
    this.save(
      ok
        ? run_started(this.read(), run.id, member.label)
        : run_refused(this.read(), run.id, queued, now_ms),
    )
    if (ok && ended !== undefined) {
      void ended.then(() => this.agent_ended(run.id, request_id, member.id))
    }
    return ok ? 'taken' : 'refused'
  }

  private agent_ended(run_id: string, request_id: string, member: string): void {
    assert(run_id.length > 0, 'an ended agent names its run')
    assert(member.length > 0, 'an ended agent is a member')
    const run = this.read().runs.find((r) => r.id === run_id)

    if (run === undefined || run.phase !== 'started' || run.request_id !== request_id) return

    try {
      this.ports.lost?.(run.board, request_id, member)
      this.settle(run)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} The run whose agent ended waits for the next change.`)
    }
  }

  pump(): void {
    if (!this.ports.on()) return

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
        this.decided(
          schedule_fire(this.read(), this.ports.now_ms(), this.ports.ids, this.ports.zone),
        )
        this.starts()
      }

      assert(!this.again, 'a pump leaves nothing asked of it')
    } finally {
      this.pumping = false
    }
  }

  private decided(decisions: Decisions): void {
    assert(
      decisions.decided.every((id) => decisions.state.runs.some((r) => r.id === id)),
      'each run decided is in the state decided',
    )

    if (decisions.state !== this.read()) this.save(decisions.state)

    assert(this.read() === decisions.state, 'what was decided is durable before it starts')
  }

  private consume(): void {
    const epoch = this.stream.epoch()
    let state = this.read()

    if (state.stream_epoch !== epoch) {
      state = { ...state, version: state.version + 1, cursor: 0, stream_epoch: epoch }
      this.save(state)
      state = this.read()
    }

    const read = this.stream.after(state.cursor, stream_entries_max)

    if (read.gap) {
      console.error('Workflows missed some of the board event stream; runs may wait.')

      for (const run of this.read().runs.filter((one) => one.phase === 'started')) {
        this.settle(run)
      }

      state = this.read()
    }

    if (read.entries.length === 0) return

    assert(read.entries[0]!.seq > state.cursor, 'only what is past the cursor is read')

    for (const entry of read.entries) state = stream_consume(state, entry)

    assert(state.cursor === read.entries.at(-1)!.seq, 'the cursor moves past what was read')
    this.save(state)
  }

  recover(): void {
    if (!this.ports.on()) return

    const open = this.read().runs.filter((r) => r.phase === 'started')
    assert(
      open.every((r) => r.outcome === null),
      'an open run has no outcome yet',
    )

    const boards = new Set(open.map((r) => r.board))
    assert(boards.size <= open.length, 'each board opened has an open run')

    for (const board of boards) this.ports.open(board)

    for (const run of open) this.settle(run)

    this.pump()
  }

  private settle(run: Run): void {
    assert(run.phase === 'started' && run.outcome === null, 'only an open run is settled')
    const read = this.ports.journal(run.board, run.request_id)
    const now_ms = this.ports.now_ms()

    if (read === 'open') return

    const outcome: RunOutcome =
      read === 'missing'
        ? {
            outcome: 'failed',
            title: null,
            output: 'Its request was let go of.',
            steps: [],
            ended_at_ms: now_ms,
          }
        : read
    const ended = run_end(this.read(), run.id, outcome)

    if (ended !== this.read()) this.save(ended)

    assert(this.read().runs.find((r) => r.id === run.id)?.phase !== 'started', 'it is settled')
  }
}
