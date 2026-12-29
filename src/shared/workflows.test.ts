// Workflows as pure state: a play's key is one run whoever plays it, the reader ends a run from
// its request's end once, and a change keeps what it leaves out.

import { expect, test } from 'bun:test'
import type { StreamEntry } from './board_stream'
import type { RunOutcome, RunOutcomeKind } from './run_outcome'
import { run_decide, stream_consume } from './workflow_runs'
import {
  workflow_add,
  workflow_about_valid,
  workflow_change,
  workflow_chat_add,
  workflow_chats_max,
  workflow_done,
  workflow_remove,
  workflow_request_text,
  workflows_board_removed,
  workflow_thinking_valid,
  workflows_empty,
  workflows_state_valid,
  type RunBy,
  type WorkflowState,
} from './workflows'

const board = 'aaaaaaaaaaaaaaa1'
const wid = (n: number) => n.toString(16).padStart(16, '0')
const rid = (n: number) => `0190a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`
const you: RunBy = { kind: 'person' }
const agent: RunBy = { kind: 'agent', name: 'Claude' }

function added(state: WorkflowState, n: number) {
  const input = { id: wid(n), name: `W${n}`, board, recipe: 'Do it.', schedule: null }
  const change = workflow_add(state, input, 1)
  if (!change.ok) throw new Error(change.code)
  return change.state
}

const outcome = (kind: RunOutcomeKind): RunOutcome => ({
  outcome: kind,
  title: null,
  output: 'Three new issues.',
  steps: [],
  ended_at_ms: 5,
})

const ended = (seq: number, request_id: string, kind: RunOutcomeKind): StreamEntry => ({
  seq,
  at_ms: 5,
  kind: 'request_ended',
  board,
  request: `e${seq}`,
  request_id,
  outcome: outcome(kind),
})

const play = (n: number, key: string, by: RunBy) => ({
  id: wid(100 + n),
  workflow: wid(1),
  request_id: rid(n),
  cause: `play:${key}`,
  by,
})

function played(): WorkflowState {
  const change = run_decide(added(workflows_empty(), 1), play(1, 'k', you), 3)
  if (!change.ok) throw new Error(change.code)
  return change.state
}

test('a key played again, by the person or an agent, is the same run', () => {
  const state = played()
  const again = run_decide(state, play(2, 'k', agent), 4)
  expect(again.ok && again.run.id).toBe(wid(101))
  expect(again.ok && again.state).toBe(state)
  const other = run_decide(state, play(3, 'other', agent), 4)
  expect(other.ok && other.run).toMatchObject({ by: agent, phase: 'starting' })
})

test('the reader ends a run once from its request end, and moves its cursor with it', () => {
  for (const kind of ['done', 'failed', 'stopped'] as const) {
    const consumed = stream_consume(played(), ended(7, rid(1), kind))
    expect(consumed.cursor).toBe(7)
    expect(consumed.runs[0]).toMatchObject({ phase: 'ended', outcome: outcome(kind) })

    // The same end read again, as by a reader whose cursor was lost, changes no outcome.
    const again = stream_consume({ ...consumed, cursor: 6 }, ended(7, rid(1), 'failed'))
    expect(again.runs[0]!.outcome).toEqual(outcome(kind))
    expect(again.runs.length).toBe(1)
  }
})

test('the request is the recipe, run once', () => {
  const state = added(workflows_empty(), 1)
  const text = workflow_request_text(state.workflows[0]!)
  expect(text).toBe('Run the workflow W1 once, on your own, and report back.\n\nDo it.')
})

test('a change keeps what it leaves out; a schedule is switched on and off', () => {
  const state = added(workflows_empty(), 1)
  const change = workflow_change(state, wid(1), { name: undefined, recipe: 'Do more.' })
  expect(change).toMatchObject({ ok: true, workflow: { name: 'W1', recipe: 'Do more.' } })
  const schedule = {
    days: [1, 5] as const,
    minute: 540,
    due_ms: 9,
    on: true,
    from: null,
    until: '2027-01-31',
  }
  const on = workflow_change(state, wid(1), { schedule })
  expect(on).toMatchObject({ ok: true, workflow: { schedule } })
  const off = on.ok
    ? workflow_change(on.state, wid(1), { schedule: { ...schedule, on: false } })
    : on
  expect(off).toMatchObject({ ok: true, workflow: { schedule: { ...schedule, on: false } } })
})

test('a workflow removed keeps its open runs; a board removed takes all of its own', () => {
  const state = played()
  const removed = workflow_remove(state, wid(1))
  expect(removed.ok && removed.state.runs.length).toBe(1)
  const gone = workflows_board_removed(state, board)
  expect(gone.workflows).toEqual([])
  expect(gone.runs).toEqual([])
  expect(workflow_remove(state, wid(9))).toMatchObject({ ok: false, code: 'not_found' })
})

test("a panel's chats are kept once each, the newest few, and a change keeps them", () => {
  const state = added(workflows_empty(), 1)
  const chat = (n: number) => `m-${'c'.repeat(15)}${n}-1`
  let next = state

  for (let n = 1; n <= workflow_chats_max + 2; n += 1) {
    const kept = workflow_chat_add(next, wid(1), chat(n))
    if (!kept.ok) throw new Error(kept.code)
    next = kept.state
  }

  const chats = next.workflows[0]!.chats
  expect(chats).toHaveLength(workflow_chats_max)
  expect(chats?.at(0)).toBe(chat(3))
  expect(chats?.at(-1)).toBe(chat(workflow_chats_max + 2))
  const again = workflow_chat_add(next, wid(1), chat(5))
  expect(again.ok && again.state).toBe(next)
  const renamed = workflow_change(next, wid(1), { name: 'Renamed' })
  expect(renamed.ok && renamed.workflow?.chats).toEqual(chats)
  expect(workflow_chat_add(next, wid(9), chat(1))).toMatchObject({ ok: false, code: 'not_found' })
  expect(workflows_state_valid(next)).toBe(true)
  const doubled = { ...next.workflows[0]!, chats: [chat(1), chat(1)] }
  expect(workflows_state_valid({ ...next, workflows: [doubled] })).toBe(false)
})

test('what a panel tells its agent names the workflow, and the run, by their ids', () => {
  expect(workflow_about_valid({ workflow: wid(1) })).toBe(true)
  expect(workflow_about_valid({ workflow: wid(1), run: wid(2) })).toBe(true)
  const bad_ones = [{ workflow: 'one' }, { workflow: wid(1), run: 7 }, { workflow: wid(1), x: 1 }]
  for (const bad of bad_ones) {
    expect(workflow_about_valid(bad)).toBe(false)
  }
  expect(workflow_about_valid([wid(1)])).toBe(false)
  expect(workflow_about_valid(null)).toBe(false)
})

test('a model of its own is whole or none, is kept by a change, and cleared by null', () => {
  const opus = { agent: 'Claude', model: 'opus', effort: 'high' } as const
  expect(workflow_thinking_valid(opus)).toBe(true)
  expect(workflow_thinking_valid({ ...opus, effort: null })).toBe(true)
  for (const bad of [
    { ...opus, effort: 'loud' },
    { ...opus, model: '--yolo' },
    { agent: 'Claude', model: 'opus' },
    { ...opus, extra: 1 },
    null,
  ]) {
    expect(workflow_thinking_valid(bad)).toBe(false)
  }

  // A state written before workflows had a model reads as it was.
  const before = added(workflows_empty(), 1)
  expect(workflows_state_valid(JSON.parse(JSON.stringify(before)))).toBe(true)

  const own = workflow_change(before, wid(1), { thinking: opus })
  expect(own.ok && own.workflow?.thinking).toEqual(opus)
  const renamed = own.ok ? workflow_change(own.state, wid(1), { name: 'Renamed' }) : own
  expect(renamed.ok && renamed.workflow?.thinking).toEqual(opus)
  const cleared = renamed.ok ? workflow_change(renamed.state, wid(1), { thinking: null }) : renamed
  expect(cleared.ok && cleared.workflow?.thinking).toBeNull()
  const broken = { ...before, workflows: [{ ...before.workflows[0], thinking: { model: 'x' } }] }
  expect(workflows_state_valid(broken)).toBe(false)
})

test('a workflow fallback must be a different model than its primary', () => {
  const astra = { agent: 'ChatGPT', model: 'gpt-6.3-astra', effort: 'xhigh' as const }
  const mini = { agent: 'ChatGPT', model: 'gpt-6.3-mini', effort: 'medium' as const }
  const opus = { agent: 'Claude', model: 'opus-5.5', effort: 'medium' as const }
  const base = workflow_change(added(workflows_empty(), 1), wid(1), { thinking: astra })
  expect(base.ok).toBe(true)
  if (!base.ok) return

  // Same agent + same model is refused, even with a different thinking level.
  const same = workflow_change(base.state, wid(1), {
    fallback: { ...astra, effort: 'low' },
  })
  expect(same.ok).toBe(false)

  // Different model on the same provider is accepted.
  const same_provider = workflow_change(base.state, wid(1), { fallback: mini })
  expect(same_provider.ok && same_provider.workflow?.fallback).toEqual(mini)
  if (!same_provider.ok) return

  // Different provider is accepted.
  const other_provider = workflow_change(same_provider.state, wid(1), { fallback: opus })
  expect(other_provider.ok && other_provider.workflow?.fallback).toEqual(opus)
  if (!other_provider.ok) return

  // Changing primary to match the kept fallback clears fallback so they stay distinct.
  const collided = workflow_change(other_provider.state, wid(1), { thinking: opus })
  expect(collided.ok && collided.workflow?.thinking).toEqual(opus)
  expect(collided.ok && collided.workflow?.fallback).toBeNull()
})

test('the agent of a run ends a workflow that runs until it is done, once', () => {
  const settings = { days: [1] as const, minute: 540, due_ms: 1, on: true, from: null, until: null }
  const base = { id: wid(1), name: 'Check', board, recipe: 'Check the list.' }
  const means = 'Everything on the list is proved done'
  const schedule = { ...settings, done: { at_ms: null, why: null } }
  const made = workflow_add(workflows_empty(), { ...base, schedule, done_means: means }, 1)
  if (!made.ok) throw new Error(made.code)
  const text = workflow_request_text(made.state.workflows[0]!)
  expect(text).toContain(means)
  expect(text).toContain(`yink workflow-done --binding <your binding> --id ${wid(1)}`)
  const done = workflow_done(made.state, wid(1), 'All six are proved.', 7)
  if (!done.ok || !done.workflow) throw new Error('refused')
  expect(done.workflow.schedule?.done).toEqual({ at_ms: 7, why: 'All six are proved.' })
  expect(workflow_request_text(done.workflow)).not.toContain('workflow-done')
  const again = workflow_done(done.state, wid(1), 'Said twice.', 9)
  expect(again.ok && again.state).toBe(done.state)
  expect(workflow_done(done.state, wid(9), 'Gone.', 9)).toMatchObject({ code: 'not_found' })

  // Its times are in order, each once, and no more than a day holds.
  const timed = (also: number[]) => ({
    ...made.state,
    workflows: [{ ...made.state.workflows[0]!, schedule: { ...settings, also } }],
  })
  expect(workflows_state_valid(timed([900, 1260]))).toBe(true)
  for (const bad of [[], [540], [900, 600], Array.from({ length: 12 }, (_, i) => 600 + i)]) {
    expect(workflows_state_valid(timed(bad))).toBe(false)
  }

  // One with another end is not its agent's to end, and it has one end at a time.
  const never = workflow_change(made.state, wid(1), { schedule: settings })
  if (!never.ok) throw new Error(never.code)
  expect(workflow_done(never.state, wid(1), 'Done.', 9)).toMatchObject({ code: 'invalid' })
  const both = { ...made.state.workflows[0]!, schedule: { ...schedule, until: '2027-01-31' } }
  expect(workflows_state_valid({ ...made.state, workflows: [both] })).toBe(false)
  const longest = { ...made.state.workflows[0]!, name: 'n'.repeat(60), recipe: 'r'.repeat(3000) }
  const text_longest = workflow_request_text({ ...longest, done_means: 'm'.repeat(120) })
  expect(text_longest.length).toBeLessThanOrEqual(4000)
})

test('a saved workflow keeps old releases readable and its extra schedule', async () => {
  const { envelope_decode, envelope_encode } = await import('../server/storage')
  const { state_file_write } = await import('../server/state_file')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { workflows_state_bytes_max } = await import('./workflows')
  const { workflows_read } = await import('../server/workflow_store')
  const schedule = {
    days: [1] as const,
    minute: 540,
    due_ms: 5,
    on: true,
    from: null,
    until: null,
    also: [900],
    done: { at_ms: null, why: null },
  }
  const made = workflow_add(
    workflows_empty(),
    { id: wid(1), name: 'Check', board, recipe: 'Do it.', schedule },
    1,
  )
  expect(made.ok).toBe(true)
  if (!made.ok) return
  const done = workflow_done(made.state, wid(1), 'All done.', 7)
  expect(done.ok).toBe(true)
  if (!done.ok) return
  const disk = new SimulatedDisk()
  const file = {
    name: 'workflows.state' as const,
    kind: 'workflows' as const,
    bytes_max: workflows_state_bytes_max,
    valid: workflows_state_valid,
  }
  state_file_write(disk, file, done.state)
  const saved = envelope_decode(disk.read('workflows.state')!, 'workflows')
  expect(saved.ok).toBe(true)
  if (!saved.ok) return
  const payload = JSON.parse(new TextDecoder().decode(saved.envelope.payload)) as {
    workflows: { schedule: Record<string, unknown> }[]
  }
  expect(Object.keys(payload.workflows[0]!.schedule).sort()).toEqual([
    'days', 'due_ms', 'from', 'minute', 'on', 'until',
  ])
  const read = workflows_read(disk)
  expect(read.workflows[0]!.schedule).toMatchObject({
    also: [900],
    done: { at_ms: 7, why: 'All done.' },
  })
  payload.workflows[0]!.schedule.minute = 600
  disk.write_atomic('workflows.state', envelope_encode({
    kind: 'workflows',
    label: '-',
    payload: new TextEncoder().encode(JSON.stringify(payload)),
  }))
  const changed = workflows_read(disk)
  expect(changed.workflows[0]!.schedule).toMatchObject({ minute: 600 })
  expect(changed.workflows[0]!.schedule?.also).toBeUndefined()
  expect(changed.workflows[0]!.schedule?.done).toBeUndefined()
})
