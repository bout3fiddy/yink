// An agent's helpers, read from Claude Code's list of the background tasks running (as it
// printed them, 2.x), and what Home says of an agent while they work.

import { expect, test } from 'bun:test'
import {
  agent_with_helpers,
  helpers_at_work,
  helpers_none,
  helpers_of_tasks,
  helpers_report,
  helpers_valid,
  helpers_words,
  tasks_line,
} from './agent_helpers'
import type { AgentNow } from './board_agents_now'

const helper_task = {
  task_id: 'ae36b9d072d63172e',
  run_id: '0mxpcb5j6-2e310dcf',
  task_type: 'local_agent',
  subagent_type: 'general-purpose',
  description: 'count files',
  start_time: 1_797_377_757_377,
  accepts_messages: true,
}
const shell_task = { task_id: 'b77b50xs1', task_type: 'local_bash', description: 'sleep 8' }
const now_ms = 1_797_377_760_000

const idle: AgentNow = {
  board: '7592756392000006',
  id: 'm-a',
  name: 'Moss',
  state: 'idle',
  text: '',
  page: null,
  page_name: null,
  since_ms: 0,
  step_ms: 0,
}

test('the helpers are the agents in the list; a shell left running is none', () => {
  const helpers = helpers_of_tasks([helper_task, shell_task], now_ms)
  expect(helpers).toEqual([
    { id: helper_task.task_id, text: 'count files', since_ms: 1_797_377_757_377 },
  ])
  expect(helpers_of_tasks([], now_ms)).toEqual([])
  expect(helpers_of_tasks('nonsense', now_ms)).toEqual([])
  expect(helpers_of_tasks([{ task_type: 'local_agent' }], now_ms)).toEqual([])
})

test('a bridge says its helpers as Claude lists them, and the list reads back the same', () => {
  const helpers = [{ id: 't', text: 'draft vision', since_ms: 5 }]
  const line = tasks_line(helpers)
  expect(line).toMatchObject({ type: 'system', subtype: 'background_tasks_changed' })
  expect(helpers_of_tasks(line.tasks, now_ms)).toEqual(helpers)
  expect(tasks_line([]).tasks).toEqual([])
})

test('the report names how many work, the newest, and since the first began', () => {
  const report = helpers_report(
    [
      { id: 'a', text: 'read the code', since_ms: 10 },
      { id: 'b', text: 'draft  the\nvision', since_ms: 20 },
    ],
    null,
  )
  expect(report).toEqual({ helpers: 2, text: 'draft the vision', since_ms: 10, own_turn: false })
  expect(helpers_valid(report)).toBe(true)
  expect(helpers_report([], null)).toEqual(helpers_none)
  expect(helpers_at_work(helpers_none)).toBe(false)
  expect(helpers_report([], 30)).toEqual({ ...helpers_none, since_ms: 30, own_turn: true })
  expect(helpers_valid({ ...report, extra: 1 })).toBe(false)
  expect(helpers_valid({ ...report, helpers: -1 })).toBe(false)
  expect(helpers_valid({ ...report, text: 'x'.repeat(201) })).toBe(false)
})

test('an agent idle by its requests is at work while its helpers are, in its own voice', () => {
  const one = helpers_report([{ id: 'a', text: 'Draft the vision', since_ms: 10 }], null)
  expect(agent_with_helpers(idle, one)).toEqual({
    ...idle,
    state: 'working',
    text: 'My helper is at work: Draft the vision',
    since_ms: 10,
    step_ms: 10,
  })
  const two = helpers_report(
    [
      { id: 'a', text: 'a', since_ms: 1 },
      { id: 'b', text: 'b', since_ms: 2 },
    ],
    null,
  )
  expect(helpers_words(two)).toBe('My 2 helpers are at work: b')
  expect(helpers_words(helpers_report([], 5))).toBe("Going on from my helper's work")
  expect(agent_with_helpers(idle, null)).toBe(idle)
  expect(agent_with_helpers(idle, helpers_none)).toBe(idle)
})

test('an agent that asks or works on a request says so, whatever its helpers', () => {
  const report = helpers_report([{ id: 'a', text: 'x', since_ms: 1 }], null)
  const asks = { ...idle, state: 'asks' as const, text: 'Which one?' }
  const working = { ...idle, state: 'working' as const, text: 'Reading', since_ms: 9 }
  expect(agent_with_helpers(asks, report)).toBe(asks)
  expect(agent_with_helpers(working, report)).toBe(working)
})
