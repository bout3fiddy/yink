import { expect, test } from 'bun:test'
import { request_words, type HostRequest } from './agent_host_core'
import {
  DrawerCore,
  drawer_full,
  drawer_gone,
  drawer_jobs_max,
  lane_pick,
  spares_max,
  type DrawerAction,
} from './drawer_core'

function drawer() {
  let count = 0
  const core = new DrawerCore(() => `uuid-${++count}`)
  const written = (actions: DrawerAction[]) =>
    actions.flatMap((action) => (action.kind === 'write' ? [JSON.parse(action.line)] : []))
  return { core, written }
}

const job = (id: string) => ({ id, text: `draw ${id}` })
const result = (words: string, subtype = 'success') => ({ type: 'result', subtype, result: words })
const step = (description: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name: 'Bash', input: { description } }] },
})

test('the drawer draws one at a time, shows its steps and answers with its last words', () => {
  const { core, written } = drawer()
  const first = written(core.draw(job('a')))
  expect(first).toHaveLength(1)
  expect(first[0].message.content[0].text).toBe('draw a')
  expect(core.draw(job('b'))).toEqual([])
  expect(core.draw(job('a'))).toEqual([])
  expect(core.holding()).toEqual(['a', 'b'])
  expect(core.claude(step('Apply one edit'))).toEqual([
    { kind: 'step', id: 'a', text: 'Apply one edit' },
  ])
  expect(core.claude(step('Apply one edit'))).toEqual([])
  const ended = core.claude(result('A blue card, under the title.'))
  expect(ended[0]).toEqual({
    kind: 'done',
    id: 'a',
    text: 'A blue card, under the title.',
    failed: false,
  })
  expect(written(ended)[0].message.content[0].text).toBe('draw b')
  expect(core.holding()).toEqual(['b'])
  expect(core.claude(result('', 'error_during_execution'))[0]).toMatchObject({
    kind: 'done',
    id: 'b',
    failed: true,
  })
  expect(core.idle()).toBe(true)
})

test('a job that is more than drawing is handed up with why, and nothing is answered', () => {
  const { core } = drawer()
  core.draw(job('a'))
  expect(core.claude(result('HANDUP: it needs the test results.'))).toEqual([
    { kind: 'handed_up', id: 'a', why: 'it needs the test results.' },
  ])
  expect(core.idle()).toBe(true)
})

test('the drawer holds a bounded queue and hands the overflow up', () => {
  const { core } = drawer()
  core.draw(job('first'))

  for (let n = 0; n < drawer_jobs_max; n++) expect(core.draw(job(`j${n}`))).toEqual([])

  expect(core.draw(job('over'))).toEqual([{ kind: 'handed_up', id: 'over', why: drawer_full }])
  expect(core.holding()).toHaveLength(drawer_jobs_max + 1)
})

test('a drawer that goes hands up everything it held', () => {
  const { core } = drawer()
  core.draw(job('a'))
  core.draw(job('b'))
  expect(core.gone()).toEqual([
    { kind: 'handed_up', id: 'a', why: drawer_gone },
    { kind: 'handed_up', id: 'b', why: drawer_gone },
  ])
  expect(core.idle()).toBe(true)
})

test('a question before acting is asked, and answered to the drawer alone', () => {
  const { core, written } = drawer()
  core.draw(job('a'))
  const request = { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } }
  const asked = core.claude({ type: 'control_request', request_id: 'r1', request })
  expect(asked).toEqual([{ kind: 'ask', key: 'uuid-2', tool: 'Bash', input: { command: 'ls' } }])
  expect(core.answer('other', true)).toEqual([])
  const allowed = written(core.answer('uuid-2', true))
  expect(allowed[0].response).toMatchObject({ request_id: 'r1', response: { behavior: 'allow' } })
  expect(core.answer('uuid-2', true)).toEqual([])
})

test("a delegated drawing takes the kept drawer when free, a spare when not", () => {
  expect(lane_pick(true, 0)).toBe('kept')
  expect(lane_pick(true, spares_max)).toBe('kept')
  expect(lane_pick(false, 0)).toBe('spare')
  expect(lane_pick(false, spares_max - 1)).toBe('spare')
  expect(lane_pick(false, spares_max)).toBe('kept')
  expect(lane_pick(null, 0)).toBe('kept')
  expect(() => lane_pick(false, spares_max + 1)).toThrow()
})

test('a hydrated request reaches the agent once', () => {
  const req: HostRequest = {
    id: 'tk-1',
    state: 'received',
    text: '@Fern Talked while sketching: take 0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
    selection: { session: 's', ids: ['shape:1'], hash: 'h' },
    hydrated: 'Pre-hydrated take bundle\nbase_sequence: 7\n- shape:1 draw box=10,20 40x40',
  }
  const thinker_text = request_words(req)
  expect(thinker_text).toContain('Pre-hydrated take bundle')
  expect(thinker_text).not.toContain('"hydrated":')
})

test('a handed-up reason reaches the agent cleaned and bounded', () => {
  const { core } = drawer()
  core.draw(job('a'))
  const noisy = `\u{202E}${'x'.repeat(40_000)}\u0001`
  const actions = core.claude(result(`HANDUP: it needs thought. ${noisy}`))
  expect(actions).toHaveLength(1)
  const handed = actions[0]!
  expect(handed.kind).toBe('handed_up')
  if (handed.kind !== 'handed_up') return
  expect(handed.why.startsWith('it needs thought.')).toBe(true)
  expect(handed.why.includes('\u202E')).toBe(false)
  expect(handed.why.includes('\u0001')).toBe(false)
  expect(Buffer.from(handed.why).length).toBeLessThanOrEqual(16 * 1024)
})
