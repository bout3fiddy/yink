import { expect, test } from 'bun:test'
import { tasks_line } from '../shared/agent_helpers'
import type { Who } from '../shared/board_news'
import {
  after_stop_note,
  agent_wait_ticks,
  answer_text,
  carried_message,
  HostCore,
  earlier_lines,
  name_from,
  late_ticks,
  let_in_note,
  paused_note,
  pausing,
  steer_note,
  relisten_after,
  relisten_ms_first,
  relisten_ms_max,
  return_ms_short,
  returns_after,
  returns_max,
  step_text,
  stopped_along_message,
  type HostAction,
} from './agent_host_core'

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`

function host(helpers_stay = false) {
  let count = 0
  const core = new HostCore(
    () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`,
    undefined, undefined, undefined, helpers_stay,
  )
  const written = (actions: HostAction[]) =>
    actions.flatMap((action) => (action.kind === 'write' ? [JSON.parse(action.line)] : []))
  const acks = (actions: HostAction[]) => actions.filter((action) => action.kind === 'ack')
  core.claude({ type: 'result', subtype: 'success', result: 'Wren' })
  return { core, written, acks }
}

test('an agent carrying on an earlier chat reads it, oldest first, before naming itself', () => {
  const fern = { id: 'm-000000000000000f-1', label: 'Fern' }
  const ash = { id: 'm-000000000000000a-2', label: 'Ash', chat: fern.id }
  const moss = { id: 'm-000000000000000d-3', label: 'Moss' }
  const asked = (n: number, text: string, claim: Who, reply: string | null) => ({
    text,
    claim,
    reply,
    created_at_ms: n * 10,
    answered_at_ms: reply === null ? null : n * 10 + 5,
  })
  const items = [
    asked(1, '@Fern put Fit on the canvas', fern, 'Fit is at the foot.'),
    asked(2, 'make it round', moss, 'Round now.'),
    { ...asked(3, '', ash, 'Ash here.'), heard: 'and the eraser?' },
  ]
  const messages = [{ author: fern, text: 'Done for today.', created_at_ms: 15 }]
  const earlier = earlier_lines(fern.id, items, messages, [moss])
  expect(earlier?.began).toBe('Fern')
  expect(earlier?.lines).toBe(
    [
      'Person: put Fit on the canvas',
      'Fern: Fit is at the foot.',
      'Fern: Done for today.',
      'Person: and the eraser?',
      'Ash: Ash here.',
    ].join('\n\n'),
  )

  const core = new HostCore(() => id(1))
  const [write] = core.begin(['Moss'], 'Board UX', earlier)
  const said = JSON.parse((write as { line: string }).line).message.content[0].text
  expect(said).toContain('You carry on a chat there that Fern began')
  expect(said).toContain('Person: put Fit on the canvas')
  expect(said.indexOf('Fit is at the foot.')).toBeLessThan(said.indexOf('Choose a name'))
})

const replay = (uuid: string) => ({ type: 'user', isReplay: true, uuid })
const tool = (name: string, input: object) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name, input }] },
})
const result = (words: string, subtype = 'success') => ({ type: 'result', subtype, result: words })

test('the agent names itself before it joins, and a name that cannot be shown is none', () => {
  const core = new HostCore(() => id(1))
  const [write] = core.begin(['Pip', 'Moss'], 'Mechanics')
  expect(write!.kind).toBe('write')
  const said = JSON.parse((write as { line: string }).line).message.content[0].text
  expect(said).toContain('"Mechanics"')
  expect(said).toContain('Already on it: Pip, Moss.')
  core.claude(replay(JSON.parse((write as { line: string }).line).uuid))
  expect(core.claude(result('**Fennel**'))).toEqual([{ kind: 'named', name: 'Fennel' }])
  expect(name_from('wren.')).toBe('Wren')
  expect(name_from('Claude')).toBeNull()
  expect(name_from('')).toBeNull()
  expect(HostCore.name_fallback(['Fennel'])).toBe('Wren')
})

test('a request is taken, worked in steps and answered, each by its own id', () => {
  const { core, written, acks } = host()
  const sent = core.request({ id: id(1), state: 'queued', text: 'Run the tests' })
  expect(acks(sent)).toEqual([{ kind: 'ack', id: id(1), state: 'received' }])
  const [message] = written(sent)
  expect(message.message.content[0].text).toContain('Run the tests')
  expect(core.request({ id: id(1), state: 'received', text: 'Run the tests' })).toEqual([])

  expect(core.claude(replay(message.uuid))).toEqual([
    { kind: 'ack', id: id(1), state: 'working', turn: { id: id(1), part: 'active' } },
  ])
  const step = tool('Bash', { command: 'bun test', description: 'Run the unit tests' })
  expect(core.claude(step)).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Run the unit tests' },
  ])
  expect(core.claude(step)).toEqual([])
  expect(core.claude(result('All 12 pass.'))).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: 'All 12 pass.',
      turn: { id: id(1), part: 'answer' },
    },
  ])
  expect(core.holding()).toEqual([])
})

test('a queued request sent again is received again, not worked again', () => {
  const { core, written, acks } = host()
  const request = { id: id(1), state: 'queued', text: 'Run the tests' }
  expect(written(core.request(request))).toHaveLength(1)
  expect(core.request(request)).toEqual([{ kind: 'ack', id: id(1), state: 'received' }])
  expect(acks(core.request({ ...request, state: 'received' }))).toEqual([])
})

test('what an agent tells the person mid-turn goes to its request as said, apart', () => {
  const { core, written } = host()
  const [message] = written(core.request({ id: id(1), state: 'queued', text: 'Fix it' }))
  core.claude(replay(message.uuid))
  expect(core.claude({ type: 'said', text: '  Tests pass; merging.  ' })).toEqual([
    { kind: 'ack', id: id(1), state: 'working', said: 'Tests pass; merging.' },
  ])
  expect(core.claude({ type: 'said', text: '   ' })).toEqual([])
  const thinking = { type: 'assistant', message: { content: [{ type: 'text', text: 'Hm.' }] } }
  expect(core.claude(thinking)).toEqual([])
})

test('a message mid-turn steers it: the turn answers the newest, and the first says so', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Fix the lanes' }))
  core.claude(replay(first.uuid))
  const [second] = written(core.request({ id: id(2), state: 'queued', text: 'Only on the iPad' }))
  expect(core.claude(replay(second.uuid))).toEqual([
    { kind: 'ack', id: id(2), state: 'working', turn: { id: id(1), part: 'active' } },
  ])
  expect(core.claude(tool('Read', { file_path: '/a/b/lanes.ts' }))).toEqual([
    { kind: 'ack', id: id(2), state: 'working', message: 'Reading `lanes.ts`' },
  ])
  expect(core.claude(result('Fixed, iPad only.'))).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: carried_message,
      turn: { id: id(1), part: 'carried' },
    },
    {
      kind: 'ack', id: id(2), state: 'updated', message: 'Fixed, iPad only.',
      turn: { id: id(1), part: 'answer' },
    },
  ])
})

test('another agent asking mid-turn waits for its own turn; the person keeps theirs', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Any attack vector?' }))
  core.claude(replay(first.uuid))
  const thistle = { asked_by: 'Thistle', asked_from: 'f53bef65e9000013' }
  const asked = core.request({ id: id(2), state: 'queued', text: 'Split the work?', ...thistle })
  expect(asked).toEqual([{ kind: 'ack', id: id(2), state: 'received' }])
  const [steer] = written(core.request({ id: id(3), state: 'queued', text: 'Only the cert' }))
  core.claude(replay(steer.uuid))
  expect(core.in_hand()).toEqual([id(1), id(3)])
  expect(core.holding()).toEqual([id(1), id(3), id(2)])

  const ended = core.claude(result('No: the cert only signs.'))
  expect(ended.filter((action) => action.kind === 'ack')).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: carried_message,
      turn: { id: id(1), part: 'carried' },
    },
    {
      kind: 'ack', id: id(3), state: 'updated', message: 'No: the cert only signs.',
      turn: { id: id(1), part: 'answer' },
    },
  ])
  const [handed] = written(ended)
  expect(handed.message.content[0].text).toContain('Thistle, an agent of board f53bef65e9000013')
  expect(core.claude(replay(handed.uuid))).toEqual([
    { kind: 'ack', id: id(2), state: 'working', turn: { id: id(2), part: 'active' } },
  ])
  expect(core.claude(result('Yes, split it.'))).toEqual([
    {
      kind: 'ack', id: id(2), state: 'updated', message: 'Yes, split it.',
      turn: { id: id(2), part: 'answer' },
    },
  ])
  expect(core.holding()).toEqual([])

  const [again] = written(core.request({ id: id(4), state: 'queued', text: 'A' }))
  core.claude(replay(again.uuid))
  core.request({ id: id(5), state: 'queued', text: 'B', ...thistle })
  expect(core.stop(id(5))).toEqual([])
  expect(written(core.claude(result('Done A.')))).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a guest mid-turn waits for its own turn; the person keeps theirs', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Tidy the board' }))
  core.claude(replay(first.uuid))
  const guest = { id: id(2), state: 'queued', text: 'Start over', guest_name: 'Sam' }
  expect(core.request(guest)).toEqual([{ kind: 'ack', id: id(2), state: 'received' }])
  expect(core.in_hand()).toEqual([id(1)])

  const [handed] = written(core.claude(result('Tidied.')))
  expect(handed.message.content[0].text).toContain('Sam, a guest,')
  expect(core.in_hand()).toEqual([id(2)])
})

test('a request sent again after its answer went unheard is answered again, not run again', () => {
  const { core, written } = host()
  const request = { id: id(1), state: 'queued', text: 'Run the tests' }
  const [message] = written(core.request(request))
  core.claude(replay(message.uuid))
  const [answer] = core.claude(result('All 12 pass.'))
  expect(core.request({ ...request, state: 'working' })).toEqual([answer!])
  expect(core.busy()).toBe(false)

  const ack = answer as Extract<HostAction, { kind: 'ack' }>
  core.heard(ack, 500)
  expect(core.request({ ...request, state: 'working' })).toEqual([answer!])
  core.heard(ack, 409)
  expect(core.request({ ...request, state: 'working' })).toEqual([answer!])

  expect(core.request(request)).toEqual([{ kind: 'ack', id: id(1), state: 'received' }, answer!])
})

const step_ended = (tool_use_id: string, parent_tool_use_id: string | null = null) => ({
  type: 'user', parent_tool_use_id,
  message: { content: [{ type: 'tool_result', tool_use_id, content: 'ok' }] },
})
const step_begun = (step: string, parent_tool_use_id: string | null = null) => ({
  type: 'assistant', parent_tool_use_id,
  message: { content: [{ type: 'tool_use', id: step, name: 'Read', input: { file_path: step } }] },
})

test('the person’s message pauses an agent’s work between steps; it goes on after', () => {
  const { core, written, acks } = host()
  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Split?', ...thistle }))
  core.claude(replay(asked.uuid))
  core.request({ id: id(2), state: 'queued', text: 'Ready?', asked_by: 'Sorrel' })

  core.claude(step_begun('a'))
  core.claude(step_begun('b'))
  core.claude(step_begun('inner', 'b'))
  expect(core.request({ id: id(3), state: 'queued', text: 'Hello?' })).toEqual([
    { kind: 'ack', id: id(3), state: 'received', message: "Pausing Thistle's work for you." },
  ])
  expect(core.claude(step_ended('a'))).toEqual([])
  expect(core.claude(step_ended('inner', 'b'))).toEqual([])
  const [interrupt, ...more] = written(core.claude(step_ended('b')))
  expect(interrupt.request.subtype).toBe('interrupt')
  expect(more).toEqual([])

  expect(written(core.request({ id: id(4), state: 'queued', text: 'Status?' }))).toEqual([])
  const paused = core.claude(result('', 'error_during_execution'))
  expect(acks(paused)).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Paused: a person goes first.' },
  ])
  const theirs = written(paused)
  expect(theirs.map((line) => line.message.content[0].text)).toEqual([
    expect.stringContaining('Hello?'),
    expect.stringContaining('Status?'),
  ])
  for (const line of theirs) core.claude(replay(line.uuid))

  const [again, none] = written(core.claude(result('Hi.')))
  expect(none).toBeUndefined()
  expect(again.message.content[0].text).toContain('Split?')
  expect(again.message.content[0].text).toContain(paused_note)
  expect(core.claude(replay(again.uuid))).toEqual([
    { kind: 'ack', id: id(1), state: 'working', turn: { id: id(1), part: 'active' } },
  ])
  const last = core.claude(result('Yes, split it.'))
  expect(acks(last)).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: 'Yes, split it.',
      turn: { id: id(1), part: 'answer' },
    },
  ])
  expect(written(last)[0].message.content[0].text).toContain('Ready?')
})

test('work not yet taken is paused once taken; ended by itself first, it is answered', () => {
  const { core, written, acks } = host()
  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Split?', ...thistle }))
  expect(written(core.request({ id: id(2), state: 'queued', text: 'Hello?' }))).toEqual([])
  expect(written(core.claude(replay(asked.uuid)))[0].request.subtype).toBe('interrupt')
  const ended = core.claude(result('Yes.'))
  expect(acks(ended)).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: 'Yes.',
      turn: { id: id(1), part: 'answer' },
    },
  ])
  expect(written(ended)[0].message.content[0].text).toContain('Hello?')
})

test('stopped while pausing, neither the work nor the person’s message comes back', () => {
  const { core, written } = host()
  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Split?', ...thistle }))
  core.claude(replay(asked.uuid))
  core.request({ id: id(2), state: 'queued', text: 'Hello?' })
  expect(core.stop(id(1))).toEqual([])
  const [next] = written(core.claude(result('', 'error_during_execution')))
  expect(next.message.content[0].text).toContain('Hello?')
  core.claude(replay(next.uuid))
  expect(core.claude(result('Hi.'))).toHaveLength(1)
  expect(core.busy()).toBe(false)

  const [more] = written(core.request({ id: id(3), state: 'queued', text: 'More?', ...thistle }))
  core.claude(replay(more.uuid))
  core.request({ id: id(4), state: 'queued', text: 'Wait' })
  core.stop(id(4))
  const [back] = written(core.claude(result('', 'error_during_execution')))
  expect(back.message.content[0].text).toContain('More?')
})

test('work is not paused while a helper of the agent’s is at work', () => {
  const { core, written } = host()
  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Split?', ...thistle }))
  core.claude(replay(asked.uuid))
  core.claude(tasks_line([{ id: 'h', text: 'Look', since_ms: 0 }]))
  expect(core.request({ id: id(2), state: 'queued', text: 'Hello?' })).toEqual([
    { kind: 'ack', id: id(2), state: 'received', message: 'Answering Thistle first.' },
  ])
  const command = { task_id: 'c', task_type: 'local_bash', description: 'Serve' }
  const left = { type: 'system', subtype: 'background_tasks_changed', tasks: [command] }
  expect(written(core.claude(left))[0].request.subtype).toBe('interrupt')
})

test('helpers that outlive a pause do not make the person wait', () => {
  const { core, written } = host(true)
  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Split?', ...thistle }))
  core.claude(replay(asked.uuid))
  core.claude(tasks_line([{ id: 'h', text: 'Look', since_ms: 0 }]))
  const [pause] = written(core.request({ id: id(2), state: 'queued', text: 'Hello?' }))
  expect(pause.request.subtype).toBe('interrupt')
  expect(pausing(JSON.stringify(pause))).toBe(true)
  const [theirs] = written(core.claude(result('', 'error_during_execution')))
  expect(theirs.message.content[0].text).toContain('Hello?')
})

test('a step that does not end keeps the person waiting only so long', () => {
  const { core, written } = host()
  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Split?', ...thistle }))
  core.claude(replay(asked.uuid))
  core.claude(step_begun('long'))
  expect(written(core.request({ id: id(2), state: 'queued', text: 'Hello?' }))).toEqual([])
  for (let n = 1; n < late_ticks; n++) expect(core.tick()).toEqual([])
  expect(written(core.tick())[0].request.subtype).toBe('interrupt')
  expect(core.tick()).toEqual([])
})

function waited(helpers_stay = false) {
  const made = host(helpers_stay)
  const { core, written } = made
  const [work] = written(core.request({ id: id(1), state: 'queued', text: 'Build it' }))
  core.claude(replay(work.uuid))
  core.claude(step_begun('long'))
  for (const [n, asked_by] of [[2, 'Thistle'], [3, 'Birch']] as const) {
    const asked = core.request({ id: id(n), state: 'queued', text: `From ${asked_by}`, asked_by })
    expect(written(asked)).toEqual([])
  }
  const wait = (ticks = agent_wait_ticks) => {
    const actions: HostAction[] = []
    for (let n = 0; n < ticks; n++) actions.push(...core.tick())
    return actions
  }
  return { ...made, wait }
}

const cut_off = () => result('', 'error_during_execution')

test('agents who waited long are heard between steps, each in turn, and work goes on', () => {
  const { core, written, acks, wait } = waited()
  expect(wait(2 * agent_wait_ticks)).toEqual([])
  const [pause] = written(core.claude(step_ended('long')))
  expect(pausing(JSON.stringify(pause))).toBe(true)

  const paused = core.claude(cut_off())
  expect(acks(paused)).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Paused: agents who waited go first.' },
  ])
  const heard = written(paused)
  expect(heard).toHaveLength(1)
  expect(heard[0].message.content[0].text).toContain('From Thistle')
  expect(heard[0].message.content[0].text).toContain(let_in_note)
  expect(written(core.claude(replay(heard[0].uuid)))).toEqual([])
  expect(wait()).toEqual([])

  const first = core.claude(result('Hello Thistle.'))
  expect(acks(first)[0]).toMatchObject({ id: id(2), state: 'updated', message: 'Hello Thistle.' })
  const [second] = written(first)
  expect(second.message.content[0].text).toContain('From Birch')
  core.claude(replay(second.uuid))

  const [again] = written(core.claude(result('Hello Birch.')))
  expect(again.message.content[0].text).toContain('Build it')
  expect(again.message.content[0].text).toContain(paused_note)
  expect(written(core.claude(replay(again.uuid)))).toEqual([])
  core.claude(result('Built.'))
  expect(core.busy()).toBe(false)
})

test('agents wait their time, and work with no step running is paused by the clock', () => {
  const { core, written, wait } = waited()
  expect(written(core.claude(step_ended('long')))).toEqual([])
  expect(wait(agent_wait_ticks - 1)).toEqual([])
  expect(written(wait(1))[0].request.subtype).toBe('interrupt')
  expect(wait()).toEqual([])
})

test('the person goes before agents who waited, who are heard at the break after', () => {
  const { core, written, wait } = waited()
  wait()
  const [question] = written(core.request({ id: id(4), state: 'queued', text: 'Your goal?' }))
  core.claude(replay(question.uuid))
  expect(written(core.claude(step_ended('long')))).toEqual([])
  core.claude({ type: 'said', text: 'The build.' })
  core.claude(step_begun('next'))
  expect(written(core.claude(step_ended('next')))[0].request.subtype).toBe('interrupt')

  expect(written(core.request({ id: id(5), state: 'queued', text: 'And now?' }))).toEqual([])
  const texts = written(core.claude(cut_off())).map((one) => one.message.content[0].text)
  expect(texts).toHaveLength(3)
  expect(texts[2]).toContain('And now?')
  expect(texts.join()).not.toContain('From Thistle')
})

test('work an agent asked for has its own ten minutes before another agent is let in', () => {
  const { core, written, wait } = waited()
  wait()
  core.claude(step_begun('other'))
  core.claude(step_ended('long'))
  const [thistle] = written(core.claude(result('Built.')))
  expect(thistle.message.content[0].text).not.toContain(let_in_note)
  expect(written(core.claude(replay(thistle.uuid)))).toEqual([])
  expect(wait(agent_wait_ticks - 1)).toEqual([])
  expect(written(wait(1))[0].request.subtype).toBe('interrupt')

  const [birch] = written(core.claude(cut_off()))
  expect(birch.message.content[0].text).toContain('From Birch')
  core.claude(replay(birch.uuid))
  const [again] = written(core.claude(result('Hello Birch.')))
  expect(again.message.content[0].text).toContain('From Thistle')
})

test('a question answered before agents were let in is not asked for again', () => {
  const { core, written, wait } = waited()
  const [question] = written(core.request({ id: id(4), state: 'queued', text: 'Your goal?' }))
  core.claude(replay(question.uuid))
  core.claude({ type: 'said', text: 'The build.' })
  wait()
  core.claude(step_ended('long'))
  for (const cut of [cut_off(), result('Hello Thistle.')]) {
    const [heard] = written(core.claude(cut))
    core.claude(replay(heard.uuid))
  }
  const back = written(core.claude(result('Hello Birch.')))
  expect(back).toHaveLength(2)
  for (const { uuid } of back) core.claude(replay(uuid))
  expect(core.in_hand()).toEqual([id(1), id(4)])
  expect(wait(2 * late_ticks)).toEqual([])
})

test('agents who waited end no helper, and one stopped while it waits lets work go on', () => {
  const { core, written, wait } = waited()
  core.claude(step_ended('long'))
  core.claude(tasks_line([{ id: 'h', text: 'Look', since_ms: 0 }]))
  expect(wait(2 * agent_wait_ticks)).toEqual([])
  expect(written(core.claude(tasks_line([])))[0].request.subtype).toBe('interrupt')
  core.stop(id(2))
  core.stop(id(3))
  const [again] = written(core.claude(cut_off()))
  expect(again.message.content[0].text).toContain('Build it')
})

function steered(helpers_stay = false) {
  const made = host(helpers_stay)
  const { core, written } = made
  const [work] = written(core.request({ id: id(1), state: 'queued', text: 'Build it' }))
  core.claude(replay(work.uuid))
  const [question] = written(core.request({ id: id(2), state: 'queued', text: 'Your goal?' }))
  core.claude(replay(question.uuid))
  return { ...made, work, question }
}

test('a message mid-work is to be answered first, and words for it are enough', () => {
  const { core, work, question } = steered()
  expect(work.message.content[0].text).not.toContain(steer_note)
  expect(question.message.content[0].text).toContain(steer_note)
  core.claude({ type: 'said', text: 'My goal is the build.' })
  for (let n = 0; n < 2 * late_ticks; n++) expect(core.tick()).toEqual([])
})

test('words sent apart from the step after them are said, and answer the message', () => {
  const { core } = steered()
  const block = (one: Record<string, unknown>) =>
    core.claude({ type: 'assistant', message: { id: 'msg_1', content: [one] } })
  expect(block({ type: 'text', text: 'My goal is the build.' })).toEqual([])
  for (let n = 0; n < 2 * late_ticks; n++) expect(core.tick()).toEqual([])
  expect(block({ type: 'thinking', thinking: 'on' })).toEqual([])
  const step = { type: 'tool_use', id: 'one', name: 'Bash', input: { command: 'ls' } }
  const told = { kind: 'ack', id: id(2), state: 'working', said: 'My goal is the build.' }
  expect(block(step)[0]).toEqual(told as HostAction)
  expect(block({ ...step, id: 'two' })).not.toContainEqual(told as HostAction)
  expect(block({ type: 'text', text: 'All built.' })).toEqual([])
  const ended = core.claude(result('All built.'))
  expect(ended.some((one) => one.kind === 'ack' && one.said !== undefined)).toBe(false)
})

test('a message left without words pauses the work, is answered alone, and work goes on', () => {
  const { core, written, acks } = steered()
  core.claude(step_begun('long'))
  for (let n = 1; n < late_ticks; n++) expect(core.tick()).toEqual([])
  expect(written(core.tick())[0].request.subtype).toBe('interrupt')

  const paused = core.claude(result('', 'error_during_execution'))
  expect(acks(paused)).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Paused: a person goes first.' },
    { kind: 'ack', id: id(2), state: 'working', message: 'Answering you next.' },
  ])
  const [alone, ...more] = written(paused)
  expect(more).toEqual([])
  expect(alone.message.content[0].text).toContain('Your goal?')
  expect(alone.message.content[0].text).toContain('your work comes back to you')
  core.claude(replay(alone.uuid))
  for (let n = 0; n < 2 * late_ticks; n++) expect(core.tick()).toEqual([])

  const [again] = written(core.claude(result('The build.')))
  expect(again.message.content[0].text).toContain('Build it')
  expect(again.message.content[0].text).toContain(paused_note)
  core.claude(replay(again.uuid))
  core.claude(result('Built.'))
  expect(core.busy()).toBe(false)
})

test('a late question waits when a pause would end the helpers at work', () => {
  const { core } = steered()
  core.claude(tasks_line([{ id: 'h', text: 'Look', since_ms: 0 }]))
  for (let n = 0; n < 2 * late_ticks; n++) expect(core.tick()).toEqual([])
})

test('Stop ends the work, and a question it never answered is still answered, once', () => {
  const { core, written, acks } = steered()
  expect(written(core.stop(id(1)))[0].request.subtype).toBe('interrupt')
  const stopped = core.claude(result('', 'error_during_execution'))
  expect(acks(stopped)).toEqual([])
  const [question] = written(stopped)
  expect(question.message.content[0].text).toContain('Your goal?')
  expect(question.message.content[0].text).toContain('do not go on with it')
  core.claude(replay(question.uuid))
  core.stop(id(2))
  expect(core.claude(result('', 'error_during_execution'))).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a new level pauses work between steps, and it goes on once the level is taken up', () => {
  const { core, written, acks } = host()
  const [work] = written(core.request({ id: id(1), state: 'queued', text: 'Build it' }))
  core.claude(replay(work.uuid))
  core.claude(step_begun('a'))
  expect(core.rest()).toEqual([])
  expect(written(core.request({ id: id(2), state: 'queued', text: 'Faster' }))).toEqual([])
  expect(written(core.claude(step_ended('a')))[0].request.subtype).toBe('interrupt')
  const paused = core.claude(result('', 'error_during_execution'))
  expect(written(paused)).toEqual([])
  expect(acks(paused)).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Taking up its new thinking level.' },
  ])
  expect(core.busy()).toBe(false)
  const texts = written(core.rested()).map((line) => line.message.content[0].text)
  expect(texts).toEqual([
    expect.stringContaining('Build it'), expect.stringContaining('Faster'),
  ])
  expect(texts[1]).toContain(steer_note)
})

test('no agent carries on a turn: each request waits for its own, after the person’s', () => {
  const { core, written } = host()
  const birch = { asked_by: 'Birch' }
  const [asked] = written(core.request({ id: id(1), state: 'queued', text: 'Which?', ...birch }))
  core.claude(replay(asked.uuid))

  expect(core.request({ id: id(2), state: 'queued', text: 'And?', ...birch })).toEqual([
    { kind: 'ack', id: id(2), state: 'received' },
  ])
  expect(core.request({ id: id(3), state: 'queued', text: 'More?', ...birch })).toEqual([
    { kind: 'ack', id: id(3), state: 'received' },
  ])
  core.request({ id: id(4), state: 'queued', text: 'Hello?' })

  const [person] = written(core.claude(result('That one.')))
  expect(person.message.content[0].text).toContain('Hello?')
  core.claude(replay(person.uuid))
  const handed = written(core.claude(result('Hi.')))
  expect(handed.map((line) => line.message.content[0].text)).toEqual([
    expect.stringContaining('And?'),
  ])
  core.claude(replay(handed[0].uuid))
  const [last] = written(core.claude(result('Yes.')))
  expect(last.message.content[0].text).toContain('More?')
})

test('a question that ends a turn no request began is said on the board', () => {
  const { core } = host()
  const ask = '{"root":"q","elements":{"q":{"type":"Ask","props":{"ask":"Shall I push?"}}}}'
  const question = ['The fixes are ready.', '', '```visual', ask, '```'].join('\n')
  expect(core.claude(result(`Title: Fixes are ready\n\n${question}`))).toEqual([
    { kind: 'say', text: question },
  ])
  expect(core.claude(result('The checks still run.'))).toEqual([])
  expect(core.claude({ ...result(question), is_error: true })).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a drawing given back is the person’s work, in a turn of its own, its answer said', () => {
  const { core, written } = host()
  const back = 'Your drawer gave back the drawing. Draw it yourself now.'
  const [own] = written(core.own(back))
  expect(own.message.content[0].text).toBe(back)
  expect(core.busy()).toBe(true)
  expect(core.holding()).toEqual([])
  expect(core.in_hand()).toEqual([])

  expect(core.claude(replay(own.uuid))).toEqual([])
  const step = tool('Bash', { command: 'yink whiteboard-edit', description: 'Draw' })
  expect(core.claude(step)).toEqual([])
  expect(core.claude(result('Drawn myself, beside the plan.'))).toEqual([
    { kind: 'say', text: 'Drawn myself, beside the plan.' },
  ])
  expect(core.busy()).toBe(false)

  const [again] = written(core.own(back))
  core.claude(replay(again.uuid))
  const [steer] = written(core.request({ id: id(1), state: 'queued', text: 'Make it blue' }))
  core.claude(replay(steer.uuid))
  expect(core.claude(result('Drawn, in blue.'))).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: 'Drawn, in blue.',
      turn: { id: id(1), part: 'answer' },
    },
  ])

  const thistle = { asked_by: 'Thistle' }
  const [asked] = written(core.request({ id: id(2), state: 'queued', text: 'Split?', ...thistle }))
  core.claude(replay(asked.uuid))
  expect(core.own(back)).toEqual([])
  core.request({ id: id(3), state: 'queued', text: 'And?', asked_by: 'Sorrel' })
  const [next] = written(core.claude(result('Yes.')))
  expect(next.message.content[0].text).toBe(back)
})

test('a program that never echoes the message that names it is found before any request', () => {
  const echoing = new HostCore(() => id(1))
  const [named] = echoing.begin([], 'Mechanics')
  const line = JSON.parse((named as { line: string }).line)
  echoing.claude(replay(line.uuid))
  expect(echoing.claude(result('Fennel'))).toEqual([{ kind: 'named', name: 'Fennel' }])

  const deaf = new HostCore(() => id(1))
  deaf.begin([], 'Mechanics')
  expect(deaf.claude(result('Fennel'))).toEqual([
    { kind: 'unechoed' },
    { kind: 'named', name: 'Fennel' },
  ])
})

test('Stop interrupts the turn once; the stopped request is not answered, the rest say why', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  const [second] = written(core.request({ id: id(2), state: 'queued', text: 'B' }))
  core.claude(replay(first.uuid))
  core.claude(replay(second.uuid))
  const [interrupt] = written(core.stop(id(2)))
  expect(interrupt).toMatchObject({ type: 'control_request', request: { subtype: 'interrupt' } })
  expect(core.stop(id(1))).toEqual([])
  core.stop(id(1))
  expect(core.claude(result('', 'error_during_execution'))).toEqual([])

  const [third] = written(core.request({ id: id(3), state: 'queued', text: 'C' }))
  core.claude(replay(third.uuid))
  const [fourth] = written(core.request({ id: id(4), state: 'queued', text: 'D' }))
  core.claude(replay(fourth.uuid))
  expect(written(core.stop(id(4)))).toHaveLength(1)
  expect(core.claude(result('', 'error_during_execution'))).toEqual([
    {
      kind: 'ack', id: id(3), state: 'failed', message: stopped_along_message,
      turn: { id: id(3), part: 'stopped' },
    },
  ])
})

test('a request stopped before Claude took it is interrupted as soon as it is taken', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  expect(core.stop(id(1))).toEqual([])
  expect(written(core.claude(replay(first.uuid)))[0].request.subtype).toBe('interrupt')
  expect(core.claude(result('', 'error_during_execution'))).toEqual([])
  expect(core.stop(id(9))).toEqual([])
})

test('a question before acting is the person’s to answer, and the answer goes back once', () => {
  const { core, written } = host()
  const input = { command: 'rm -rf build', description: 'Remove the build' }
  const asked = core.claude({
    type: 'control_request',
    request_id: 'r1',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input },
  })
  expect(asked).toEqual([{ kind: 'ask', key: expect.any(String), tool: 'Bash', input }])
  const key = (asked[0] as { key: string }).key
  const [deny] = written(core.answer(key, false))
  expect(deny.response).toMatchObject({ request_id: 'r1', response: { behavior: 'deny' } })
  expect(core.answer(key, true)).toEqual([])

  const again = core.claude({
    type: 'control_request',
    request_id: 'r2',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input },
  })
  const [allow] = written(core.answer((again[0] as { key: string }).key, true))
  expect(allow.response.response).toEqual({ behavior: 'allow', updatedInput: input })
})

test('steps and answers fit what the board takes', () => {
  expect(step_text('Bash', { command: 'bun test\nmore' })).toBe('Running `bun test`')
  expect(step_text('Bash', { command: 'echo `date`' })).toBe("Running `echo 'date'`")
  expect(step_text('Read', { file_path: '/a/b/foot.png' })).toBe('Reading `foot.png`')
  expect(step_text('TodoWrite', {})).toBeNull()
  expect(step_text('mcp__paper__get_screenshot', {})).toBe('Using `paper get_screenshot`')
  const long = step_text('Grep', { pattern: 'x'.repeat(500) })!
  expect([...long]).toHaveLength(280)
  expect(long.endsWith('…`')).toBe(true)
  expect([...step_text('Bash', { command: 'go', description: 'y'.repeat(500) })!]).toHaveLength(280)
  expect(answer_text('', false)).toBe('Done.')
  expect(answer_text('a\x00b\r\nc', false)).toBe('ab\nc')
  expect([...answer_text('a'.repeat(9000), false)]).toHaveLength(9000)
  const cut = answer_text('🌱'.repeat(5000), false)
  expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(16 * 1024)
  expect(cut.endsWith('🌱…')).toBe(true)
})

test('a listener that stops is started again unless the agent was ended on the board', () => {
  const gone = (code: number | null, reason: string, ran_ms = 5 * 3600_000) => ({
    code,
    reason,
    ran_ms,
  })
  expect(relisten_after(gone(1, 'binding_rejected'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'invalid_binding'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'generation_changed'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'board_gone'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'daemon_gone'), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(1, 'daemon_gone'), relisten_ms_first)).toBe(2 * relisten_ms_first)

  expect(relisten_after(gone(1, 'invalid_frame'), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(1, 'upgrade_required'), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(null, ''), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(0, ''), 0)).toBe(relisten_ms_first)

  let waited = 0

  for (let stops = 0; stops < 12; stops++) waited = relisten_after(gone(1, 'retry', 10), waited)!

  expect(waited).toBe(relisten_ms_max)
  expect(relisten_after(gone(1, 'invalid_frame', relisten_ms_max), waited)).toBe(relisten_ms_first)
})

test('a request from a board of several pages says which page, and one page says none', () => {
  const { core, written } = host()
  const paged = core.request({ id: id(1), state: 'queued', text: 'Draw a box', page: 'page:b' })
  expect(written(paged)[0].message.content[0].text).toContain('sent from page:b. Work there.')
  const named = core.request({
    id: id(3), state: 'queued', text: 'Draw a box', page: 'page:c', page_name: 'Login flow',
  })
  const named_text = written(named)[0].message.content[0].text
  expect(named_text).toContain('sent from page "Login flow" (page:c). Work there.')
  const { core: plain, written: plain_written } = host()
  const one = plain.request({ id: id(2), state: 'queued', text: 'Draw a box' })
  expect(plain_written(one)[0].message.content[0].text).not.toContain('page')
})

test("the board is told after a request's words, and names on other boards before naming", () => {
  const told: string[] = []
  const core = new HostCore(
    () => id(9),
    (request) => (request.id === id(1) ? 'The board now: two pages.' : null),
  )
  const [naming] = core.begin(['Pip'], 'Mechanics', undefined, ['Pip', 'Fern', 'Moss'])
  const asked = JSON.parse((naming as { line: string }).line).message.content[0].text
  expect(asked).toContain("On the person's other boards: Fern, Moss; choose another.")
  core.claude(result('Wren'))
  core.naming_done()

  for (const n of [1, 2]) {
    const [write] = core.request({ id: id(n), state: 'received', text: `words ${n}` })
    told.push(JSON.parse((write as { line: string }).line).message.content[0].text)
  }

  expect(told[0]!.split('\n\n')[1]).toBe('words 1')
  expect(told[0]!.endsWith('\n\nThe board now: two pages.')).toBe(true)
  expect(told[1]).not.toContain('The board now')
})

test('the first echo names a turn and an unconsumed follow-up starts a new one', () => {
  const { core, written } = host()
  const send = (n: number) =>
    written(core.request({ id: id(n), state: 'queued', text: 'Paint' }))[0].uuid
  const first = send(1)
  const second = send(2)
  core.claude(replay(first))
  core.claude(replay(second))
  const third = send(3)
  expect(core.claude(result('Painted'))).toMatchObject([
    { id: id(1), turn: { id: id(1), part: 'carried' } },
    { id: id(2), turn: { id: id(1), part: 'answer' } },
  ])
  expect(core.claude(replay(third))).toMatchObject([
    { id: id(3), turn: { id: id(3), part: 'active' } },
  ])
})

test('Claude mid-turn text beside a tool is said, and heartbeats update the active turn', () => {
  const { core, written } = host()
  const sent = written(core.request({ id: id(1), state: 'queued', text: 'Check CI' }))[0].uuid
  core.claude(replay(sent))

  const progress = core.claude({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'Waiting for the CI run to finish.' },
        { type: 'tool_use', name: 'Bash', input: { description: 'Check CI' } },
      ],
    },
  })
  expect(progress).toEqual([
    { kind: 'ack', id: id(1), state: 'working', said: 'Waiting for the CI run to finish.' },
    { kind: 'ack', id: id(1), state: 'working', message: 'Check CI' },
  ])

  const bridged = core.claude({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'Running tests' },
        { type: 'tool_use', name: 'Bash', input: {}, line: 'Running tests' },
      ],
    },
  })
  expect(bridged).toEqual([{ kind: 'ack', id: id(1), state: 'working', message: 'Running tests' }])

  expect(core.heartbeat('Waiting on gate, 3 min')).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Waiting on gate, 3 min' },
  ])
  expect(core.heartbeat('Waiting on gate, 3 min')).toEqual([])
  expect(core.heartbeat('Waiting on gate, 4 min')).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Waiting on gate, 4 min' },
  ])

  expect(core.claude(result('CI passed.'))).toMatchObject([{ kind: 'ack', id: id(1) }])
  const state = core as unknown as { said: Map<string, string>; spoken: Map<string, string> }
  expect(state.said.size).toBe(0)
  expect(state.spoken.size).toBe(0)
})

test('a program stopped from outside comes back, and one that cannot stay up is let go', () => {
  expect(returns_after(0, 5 * 3600_000)).toBe(1)
  expect(returns_after(returns_max, return_ms_short)).toBe(1)

  let returns: number | null = 0
  for (let n = 1; n <= returns_max; n++) {
    returns = returns_after(returns!, 200)
    expect(returns).toBe(n)
  }
  expect(returns_after(returns!, 200)).toBeNull()
})

test('a cut request takes its new turn and an old ending cannot follow it', async () => {
  const { BoardEvents } = await import('../server/board_events')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { initial_member } = await import('../shared/board_member')
  const { request_frame, request_line } = await import('../shared/request_stream')
  const events = BoardEvents.open(new SimulatedDisk())
  const { core, written } = host()
  const binding = { session: 's', owner: initial_member.id, token: 't' }
  const request_id = (n: number) =>
    `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`
  const tell = (actions: HostAction[]) =>
    actions.flatMap((one) => {
      if (one.kind !== 'ack') return []
      const stamp = { ...one, revision: 0, now_ms: 100 }
      const after = events.ack(one.id, one.state, one.message, stamp)
      if (typeof after !== 'string') core.heard(one, 200)
      return [typeof after === 'string' ? after : after.state]
    })
  const send = (n: number, text: string) => {
    const request = { request_id: request_id(n), text, include_sketch: false }
    events.queue('sketch_notify', 'a'.repeat(16), n, id(n), request)
    const event = events.poll().find((one) => one.id === id(n))
    const frame = request_line(request_frame('s', initial_member.id, event!), binding)
    const actions = core.request(JSON.parse(frame!))
    tell(actions)
    return written(actions)[0].uuid
  }
  const echo = (uuid: string) => tell(core.claude(replay(uuid)))
  echo(send(1, 'Paint it'))
  echo(send(2, 'And sign it'))
  core.cut()
  core.returned()
  const [again] = written(core.recalled(id(2), null))
  expect(echo(again.uuid)).toEqual(['working'])
  const late = events.ack(id(2), 'updated', 'Old turn', {
    revision: 0,
    now_ms: 101,
    turn: { id: id(1), part: 'carried' },
  })
  expect(late).toBe('transition')
  expect(tell(core.claude(result('Signed.')))).toEqual(['updated'])
  expect(events.chat().events.find((one) => one.id === id(2))).toMatchObject({
    state: 'updated',
    message: 'Signed.',
    turn: { id: id(2), part: 'answer' },
  })
})

test('a stop learned before its request arrives is remembered, and it never runs', async () => {
  const { BoardEvents } = await import('../server/board_events')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { initial_member } = await import('../shared/board_member')
  const { request_frame, request_line } = await import('../shared/request_stream')
  const events = BoardEvents.open(new SimulatedDisk())
  const { core, written } = host()
  const binding = { session: 's', owner: initial_member.id, token: 't' }
  const request_id = '00000000-0000-7000-8000-000000000004'
  const request = { request_id, text: 'Delete nothing', include_sketch: false }
  expect(events.queue('sketch_notify', 'a'.repeat(16), 1, id(1), request))
    .toMatchObject({ state: 'queued' })

  const event = events.stream_next(new Set())
  const frame = request_line(request_frame('s', initial_member.id, event!), binding)
  expect(events.stop(id(1), 2)).toMatchObject({ state: 'failed', stopped: true })
  expect(core.stop(id(1))).toEqual([])

  const delivered = core.request(JSON.parse(frame!))
  expect(written(delivered)).toEqual([])
  expect(core.claude(result('Deleted.'))).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a request asked right after Stop is not stopped with the turn', () => {
  const first = host()
  const all: HostAction[] = []
  const act = (actions: HostAction[]) => {
    all.push(...actions)
    return actions
  }
  const [one] = first.written(
    act(first.core.request({ id: id(1), state: 'queued', text: 'Paint' })),
  )
  act(first.core.claude(replay(one!.uuid)))
  act(first.core.stop(id(1)))
  const late = act(first.core.request({ id: id(2), state: 'queued', text: 'Then this' }))
  const early = first.written(late)[0]
  if (early !== undefined) act(first.core.claude(replay(early.uuid)))
  const ended = act(first.core.claude(result('', 'error_during_execution')))
  const again = first.written(ended)[0]
  if (again !== undefined) act(first.core.claude(replay(again.uuid)))
  act(first.core.claude(result('Then this is done.')))
  const two = first.acks(all).filter((one) => one.id === id(2))
  expect(two.some((one) => one.state === 'failed')).toBe(false)
  expect(two.at(-1)).toMatchObject({
    kind: 'ack', id: id(2), state: 'updated', message: 'Then this is done.',
    turn: { id: id(2), part: 'answer' },
  })

  const second = host()
  const more: HostAction[] = []
  const tell = (actions: HostAction[]) => {
    more.push(...actions)
    return actions
  }
  const [a] = second.written(tell(second.core.request({ id: id(1), state: 'queued', text: 'A' })))
  const [b] = second.written(tell(second.core.request({ id: id(2), state: 'queued', text: 'B' })))
  tell(second.core.stop(id(2)))
  const c = tell(second.core.request({ id: id(3), state: 'queued', text: 'C' }))
  tell(second.core.claude(replay(a!.uuid)))
  tell(second.core.claude(replay(b!.uuid)))
  const early_c = second.written(c)[0]
  if (early_c !== undefined) tell(second.core.claude(replay(early_c.uuid)))
  const cut = tell(second.core.claude(result('', 'error_during_execution')))
  const next = second.written(cut)[0]
  if (next !== undefined) tell(second.core.claude(replay(next.uuid)))
  tell(second.core.claude(result('C done.')))
  const three = second.acks(more).filter((one) => one.id === id(3))
  expect(three.some((one) => one.state === 'failed')).toBe(false)
  expect(three.at(-1)).toMatchObject({
    kind: 'ack', id: id(3), state: 'updated', message: 'C done.',
    turn: { id: id(3), part: 'answer' },
  })
})

test('a stopped host keeps a held note its own and every earlier answer', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { work_kept_file, work_store } = await import('./work_kept')
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-held-note-'))
  try {
    const binding = path.join(folder, `${'b'.repeat(16)}-${id(9)}.binding`)
    const store = work_store(work_kept_file(binding))
    const lines = (actions: HostAction[]) => actions.flatMap((action) =>
      action.kind === 'write' ? [JSON.parse(action.line)] : [])
    let count = 0
    const uuid = () => id(100 + ++count)
    const core = new HostCore(uuid, undefined, undefined, store)
    const first = { id: id(1), state: 'received', text: 'First job' }
    const [sent] = lines(core.request(first))
    core.claude(replay(sent.uuid))
    const [answer] = core.claude(result('First answer.'))

    const guest = { id: id(2), state: 'received', text: 'Guest job', guest_name: 'Sam' }
    const [guest_sent] = lines(core.request(guest))
    core.claude(replay(guest_sent.uuid))
    core.own('Draw it yourself now.')
    core.cut()

    const [note] = lines(core.returned())
    expect(note.message.content[0].text).toBe('Draw it yourself now.')
    const next = new HostCore(uuid, undefined, undefined, store)
    expect(next.request(first)).toEqual([answer!])
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a workflow run names its workflow and keeps a turn apart from the person', async () => {
  const { BoardEvents } = await import('../server/board_events')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { initial_member } = await import('../shared/board_member')
  const { request_frame, request_line } = await import('../shared/request_stream')
  const events = BoardEvents.open(new SimulatedDisk())
  const workflow = { id: 'a'.repeat(16), name: 'Nightly' }
  const queued = events.queue('sketch_notify', 'b'.repeat(16), 100, id(1), {
    request_id: '00000000-0000-7000-8000-000000000001',
    text: 'Check the tests.',
    include_sketch: false,
    workflow,
    held_for: initial_member,
  })
  expect(queued).toMatchObject({ workflow })

  const event = events.stream_next(new Set(), initial_member)
  const binding = { session: 's', owner: initial_member.id, token: 't' }
  const line = request_line(request_frame('s', initial_member.id, event!), binding)
  expect(line).not.toBeNull()

  const { core, written } = host()
  const [message] = written(core.request(JSON.parse(line!)))
  expect(message.message.content[0].text).toStartWith(
    'Nightly, a workflow, says on the board',
  )
  core.claude(replay(message.uuid))

  const next = core.request({ id: id(2), state: 'queued', text: 'A person goes first' })
  expect(next).toContainEqual({
    kind: 'ack',
    id: id(2),
    state: 'received',
    message: "Pausing workflow Nightly's work for you.",
  })
  expect(core.in_hand()).toEqual([id(1)])
})

test('a fallback name is free on the board in any case', async () => {
  const { member_label_valid } = await import('../shared/board_member')
  const all = ['Fennel', 'Wren', 'Juniper', 'Pip', 'Sorrel', 'Tansy', 'Bramble', 'Moss', 'Agent']
  const name = HostCore.name_fallback(all)
  expect(member_label_valid(name)).toBe(true)
  expect(all.map((label) => label.toLowerCase())).not.toContain(name.toLowerCase())
  expect(HostCore.name_fallback(['FENNEL', 'wren', 'Juniper'])).toBe('Pip')
  const next = HostCore.name_fallback([...all, name])
  expect(next.toLowerCase()).not.toBe(name.toLowerCase())
  expect(all.map((label) => label.toLowerCase())).not.toContain(next.toLowerCase())
})

test('a stop older than the turn saves the work in hand from the interrupt', () => {
  const { core, written, acks } = host()
  const [current] = written(core.request({ id: id(1), state: 'queued', text: 'Now' }))
  core.claude(replay(current.uuid))
  const [next] = written(core.request({ id: id(2), state: 'queued', text: 'Next' }))
  const [stopped] = written(core.request({ id: id(3), state: 'queued', text: 'Stop' }))
  expect(core.stop(id(3))).toEqual([])
  expect(acks(core.claude(result('Now.')))).toContainEqual(
    expect.objectContaining({ id: id(1), state: 'updated' }),
  )
  expect(acks(core.claude(replay(next.uuid)))).toContainEqual(
    expect.objectContaining({ id: id(2), state: 'working' }),
  )

  const late = core.claude(replay(stopped.uuid))
  expect(written(late)[0].request.subtype).toBe('interrupt')
  const ended = core.claude(result('', 'error_during_execution'))
  expect(acks(ended)).not.toContainEqual(
    expect.objectContaining({ id: id(2), state: 'failed' }),
  )
  expect(core.in_hand()).toContain(id(2))
  const [again] = written(ended)
  expect(again.message.content[0].text).toContain('Next')
  expect(again.message.content[0].text).toContain(paused_note)
  core.claude(replay(again.uuid))
  expect(acks(core.claude(result('Next.')))).toEqual([
    {
      kind: 'ack', id: id(2), state: 'updated', message: 'Next.',
      turn: { id: id(2), part: 'answer' },
    },
  ])
  expect(core.holding()).toEqual([])
  expect(core.busy()).toBe(false)

  const [later] = written(core.request({ id: id(4), state: 'queued', text: 'Later' }))
  core.claude(replay(later.uuid))
  const [fifth] = written(core.request({ id: id(5), state: 'queued', text: 'Five' }))
  const [halted] = written(core.request({ id: id(6), state: 'queued', text: 'Six' }))
  expect(acks(core.claude(result('Success.')))).toContainEqual(
    expect.objectContaining({ id: id(4), state: 'updated' }),
  )
  expect(core.stop(id(6))).toEqual([])
  expect(acks(core.claude(replay(fifth.uuid)))).toContainEqual(
    expect.objectContaining({ id: id(5), state: 'working' }),
  )
  expect(written(core.claude(replay(halted.uuid)))[0].request.subtype).toBe('interrupt')
  const kept = core.claude(result('', 'error_during_execution'))
  expect(acks(kept)).not.toContainEqual(
    expect.objectContaining({ id: id(5), state: 'failed' }),
  )
  const [again_late] = written(kept)
  expect(again_late.message.content[0].text).toContain('Five')
  expect(again_late.message.content[0].text).toContain(paused_note)
  core.claude(replay(again_late.uuid))
  expect(acks(core.claude(result('Five.')))).toEqual([
    {
      kind: 'ack', id: id(5), state: 'updated', message: 'Five.',
      turn: { id: id(5), part: 'answer' },
    },
  ])
  expect(core.holding()).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a stop after the turn began saves the work in hand from the interrupt', () => {
  const { core, written, acks } = host()
  const [current] = written(core.request({ id: id(1), state: 'queued', text: 'Now' }))
  core.claude(replay(current.uuid))
  const [stopped] = written(core.request({ id: id(2), state: 'queued', text: 'Stop' }))
  expect(acks(core.claude(result('Now.')))).toContainEqual(
    expect.objectContaining({ id: id(1), state: 'updated' }),
  )
  const [next] = written(core.request({ id: id(3), state: 'queued', text: 'Next' }))
  core.claude(replay(next.uuid))
  expect(core.stop(id(2))).toEqual([])

  const late = core.claude(replay(stopped.uuid))
  expect(written(late)[0].request.subtype).toBe('interrupt')
  const ended = core.claude(result('', 'error_during_execution'))
  expect(acks(ended)).not.toContainEqual(
    expect.objectContaining({ id: id(3), state: 'failed' }),
  )
  expect(core.in_hand()).toContain(id(3))
  const [again] = written(ended)
  expect(again.message.content[0].text).toContain('Next')
  expect(again.message.content[0].text).toContain(paused_note)
  core.claude(replay(again.uuid))
  expect(acks(core.claude(result('Next.')))).toEqual([
    {
      kind: 'ack', id: id(3), state: 'updated', message: 'Next.',
      turn: { id: id(3), part: 'answer' },
    },
  ])
  expect(core.holding()).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a host note in hand is sent again after a silent engine is replaced', () => {
  const { core, written } = host()
  const back = 'Your drawer gave back the drawing. Draw it yourself now.'
  const [own] = written(core.own(back))
  core.claude(replay(own.uuid))

  const actions = core.restarted()
  expect(actions).toEqual([{ kind: 'recall', id: expect.stringContaining('host-') }])
  const id = (actions[0] as { id: string }).id
  const [again] = written(core.recalled(id, null))
  expect(again.uuid).not.toBe(own.uuid)
  expect(again.message.content[0].text).toBe(back)
  core.claude(replay(again.uuid))
  expect(core.claude(result('Drawn myself.'))).toEqual([{ kind: 'say', text: 'Drawn myself.' }])
  expect(core.idle()).toBe(true)

  const [unechoed] = written(core.own(back))
  const second = core.restarted()
  expect(second).toEqual([{ kind: 'recall', id: expect.stringContaining('host-') }])
  const [resent] = written(core.recalled((second[0] as { id: string }).id, null))
  expect(resent.uuid).not.toBe(unechoed.uuid)
  expect(resent.message.content[0].text).toBe(back)
})

test('paused work whose cuts are spent is asked about after a restart', async () => {
  const { cuts_max } = await import('./agent_host_core')
  type Kept = {
    id: string
    answer?: Extract<HostAction, { kind: 'ack' }>
    cut?: number
    paused?: true
  }
  const writes: Kept[][] = []
  const store = {
    read: () => writes.at(-1) ?? [],
    write: (kept: readonly Kept[]) => {
      writes.push(kept.map((one) => ({ ...one })))
    },
  }
  let count = 0
  const uuid = () =>
    `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`
  const lines = (actions: HostAction[]) =>
    actions.flatMap((action) =>
      action.kind === 'write' ? [JSON.parse(action.line)] : [])
  const core = new HostCore(uuid, undefined, undefined, store)
  const thistle = { asked_by: 'Thistle' }
  const request = { id: id(1), state: 'queued', text: 'Split?', ...thistle }
  const [first] = lines(core.request(request))
  core.claude(replay(first.uuid))

  for (let n = 1; n <= cuts_max; n++) {
    core.cut()
    expect(core.returned()).toEqual([{ kind: 'recall', id: id(1) }])
    const resumed = core.recalled(id(1), null)
    const [message] = lines(resumed)
    expect(message.message.content[0].text).toContain('Split?')
    core.claude(replay(message.uuid))
  }

  const paused = core.request({ id: id(2), state: 'queued', text: 'Hello?' })
  expect(lines(paused)[0].request.subtype).toBe('interrupt')
  core.claude(result('', 'error_during_execution'))
  core.cut()

  const next = new HostCore(uuid, undefined, undefined, store)
  expect(next.request({ ...request, state: 'working' })).toEqual([
    { kind: 'recall', id: id(1) },
  ])
  expect(next.recalled(id(1), null)).toContainEqual({
    kind: 'unsure', id: id(1), key: expect.any(String),
  })
})

test('a restart and a person’s yes do not renew the unasked cut budget', async () => {
  const { cuts_max } = await import('./agent_host_core')
  const { work_kept_file, work_store } = await import('./work_kept')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-cut-budget-'))
  try {
    const run = (name: string, before: number, after: number) => {
      const binding = path.join(folder, `${name.repeat(16)}-${id(9)}.binding`)
      const store = () => work_store(work_kept_file(binding))
      let count = 0
      const uuid = () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`
      const lines = (actions: HostAction[]) =>
        actions.flatMap((action) => action.kind === 'write' ? [JSON.parse(action.line)] : [])
      const request = { id: id(1), state: 'queued', text: 'Deploy it' }
      let core = new HostCore(uuid, undefined, undefined, store())
      core.claude(result('Wren'))
      const [first] = lines(core.request(request))
      core.claude(replay(first.uuid))

      for (let n = 0; n < before; n++) {
        core.cut()
        core.returned()
        const [again] = lines(core.recalled(id(1), null))
        core.claude(replay(again.uuid))
      }

      core = new HostCore(uuid, undefined, undefined, store())
      expect(core.request({ ...request, state: 'working' })).toEqual([
        { kind: 'recall', id: id(1) },
      ])
      const [asked] = core.recalled(id(1), null)
      expect(asked).toMatchObject({ kind: 'unsure', id: id(1) })
      const key = (asked as { key: string }).key
      const [allowed] = lines(core.answer(key, true))
      core.claude(replay(allowed.uuid))

      for (let n = 0; n < after; n++) {
        core.cut()
        core.returned()
        const resumed = lines(core.recalled(id(1), null))
        expect(resumed).toHaveLength(1)
        core.claude(replay(resumed[0].uuid))
      }
      core.cut()
      core.returned()
      expect(core.recalled(id(1), null)).toContainEqual({
        kind: 'unsure', id: id(1), key: expect.any(String),
      })
    }
    run('a', 1, cuts_max - 1)
    run('b', 0, cuts_max)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('persisted work with no answer keeps the host open until the board settles it', () => {
  const kept = [{ id: id(1) }]
  const store = {
    read: () => kept,
    write: (next: readonly { id: string }[]) => {
      kept.splice(0, kept.length, ...next)
    },
  }
  let count = 0
  const core = new HostCore(
    () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`,
    undefined, undefined, store,
  )
  expect(core.idle()).toBe(false)
  expect(core.request({ id: id(1), state: 'working', text: 'Run the tests' })).toEqual([
    { kind: 'recall', id: id(1) },
  ])
  const [asked] = core.recalled(id(1), null)
  expect(asked).toMatchObject({ kind: 'unsure', id: id(1) })
  const key = (asked as { key: string }).key
  const [allowed] = core.answer(key, true)
  expect(allowed!.kind).toBe('write')
  expect(core.idle()).toBe(false)
  core.claude(replay(JSON.parse((allowed as { line: string }).line).uuid))
  const answer = core.claude(result('All 12 pass.'))[0] as Extract<HostAction, { kind: 'ack' }>
  expect(core.idle()).toBe(false)
  core.heard(answer, 200)
  expect(core.idle()).toBe(true)
})

test('kept work the board no longer holds does not keep the host open', () => {
  const kept = [{ id: id(1) }]
  const store = {
    read: () => kept,
    write: (next: readonly { id: string }[]) => {
      kept.splice(0, kept.length, ...next)
    },
  }
  let count = 0
  const core = new HostCore(
    () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`,
    undefined, undefined, store,
  )
  expect(core.idle()).toBe(false)
  core.settled_absent(new Set([id(2)]))
  expect(core.idle()).toBe(true)
  expect(kept).toEqual([])
})

test('a later Stop keeps a question sent after an earlier Stop', () => {
  const { core, written, acks } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  core.claude(replay(first.uuid))
  expect(written(core.stop(id(1)))[0].request.subtype).toBe('interrupt')
  const [second] = written(core.request({ id: id(2), state: 'queued', text: 'P' }))
  const [third] = written(core.request({ id: id(3), state: 'queued', text: 'Q' }))
  expect(acks(core.claude(result('', 'error_during_execution')))).toEqual([])

  core.claude(replay(second.uuid))
  core.claude(replay(third.uuid))
  expect(written(core.stop(id(2)))[0].request.subtype).toBe('interrupt')
  const stopped = core.claude(result('', 'error_during_execution'))
  expect(acks(stopped)).toEqual([])
  expect(written(stopped)[0].message.content[0].text).toContain('Q')
})

test('a cut earlier chat line keeps whole characters and stays valid text', () => {
  const fern = { id: 'm-000000000000000f-1', label: 'Fern' }
  const moss = { id: 'm-000000000000000d-3', label: 'Moss' }
  const asked = (text: string) => ({
    text,
    claim: fern,
    reply: null,
    created_at_ms: 10,
    answered_at_ms: null,
  })
  const cut = earlier_lines(fern.id, [asked('a' + '😀'.repeat(800))], [], [moss])
  expect(cut?.lines).toBe(`Person: a${'😀'.repeat(749)}…`)
  expect(new TextDecoder().decode(new TextEncoder().encode(cut!.lines))).toBe(cut!.lines)
  const short = earlier_lines(fern.id, [asked('Fix the leaf 😀')], [], [moss])
  expect(short?.lines).toBe('Person: Fix the leaf 😀')
  const ascii = earlier_lines(fern.id, [asked('x'.repeat(1600))], [], [moss])
  expect(ascii?.lines).toBe(`Person: ${'x'.repeat(1500)}…`)
})
async function boarded() {
  const [{ BoardEvents }, { SimulatedDisk }, { initial_member }, { request_frame, request_line }] =
    await Promise.all([
      import('../server/board_events'), import('../simulation/simulated_disk'),
      import('../shared/board_member'), import('../shared/request_stream'),
    ])
  const events = BoardEvents.open(new SimulatedDisk())
  const { core, written, acks } = host()
  const binding = { session: 's', owner: initial_member.id, token: 't' }
  const tell = (actions: HostAction[]) => actions.flatMap((one) => {
    if (one.kind !== 'ack') return []
    const after = events.ack(one.id, one.state, one.message, { ...one, revision: 0, now_ms: 100 })
    if (typeof after !== 'string') core.heard(one, 200)
    return [typeof after === 'string' ? after : after.state]
  })
  const send = (n: number, text: string) => {
    const request_id = `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`
    const request = { request_id, text, include_sketch: false }
    events.queue('sketch_notify', 'a'.repeat(16), n, id(n), request)
    const event = events.poll().find((one) => one.id === id(n))!
    const frame = request_line(request_frame('s', initial_member.id, event), binding)
    const actions = core.request(JSON.parse(frame!))
    tell(actions)
    return written(actions)[0].uuid
  }
  return { core, written, acks, events, tell, send }
}
test('saved work echoed out of order gets its own turn and answer', async () => {
  const { core, written, events, tell, send } = await boarded()
  for (const [n, text] of [[1, 'First'], [2, 'Second'], [3, 'Third']] as const) {
    tell(core.claude(replay(send(n, text))))
  }
  const stopped = send(4, 'Stop me')
  expect(events.stop(id(4), 200)).toMatchObject({ state: 'failed', stopped: true })
  expect(core.stop(id(4))).toEqual([])
  expect(written(core.claude(replay(stopped)))[0].request.subtype).toBe('interrupt')
  const ended = core.claude(result('', 'error_during_execution'))
  const [again1, again2, again3] = written(ended)
  expect(tell(core.claude(replay(again3.uuid)))).toEqual(['working'])
  expect(tell(core.claude(replay(again2.uuid)))).toEqual(['working'])
  expect(tell(core.claude(replay(again1.uuid)))).toEqual(['working'])
  expect(tell(core.claude(result('Done.')))).toEqual(['updated', 'updated', 'updated'])
  expect(core.idle()).toBe(true)
})
test('work outside a stopped group echoed in the interrupt keeps its own turn', () => {
  const { core, written, acks } = host()
  const [one] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  const [two] = written(core.request({ id: id(2), state: 'queued', text: 'B' }))
  expect(core.stop(id(2))).toEqual([])
  expect(written(core.claude(replay(two.uuid)))[0].request.subtype).toBe('interrupt')
  expect(acks(core.claude(replay(one.uuid)))).toHaveLength(1)
  const ended = core.claude(result('', 'error_during_execution'))
  expect(acks(ended)).toEqual([])
  const [again] = written(ended)
  core.claude(replay(again.uuid))
  const answer = acks(core.claude(result('Done.')))[0] as Extract<HostAction, { kind: 'ack' }>
  expect(answer).toMatchObject({
    kind: 'ack', id: id(1), state: 'updated', message: 'Done.',
    turn: { id: id(1), part: 'answer' },
  })
  core.heard(answer, 200)
  expect(core.idle()).toBe(true)
})
test('a stopped re-handed anchor does not refuse the work outside its group', async () => {
  const { core, written, events, tell, send } = await boarded()
  for (const [n, text] of [[1, 'One'], [2, 'Two']] as const) {
    tell(core.claude(replay(send(n, text))))
  }
  const stop = send(4, 'Stop me')
  expect(events.stop(id(4), 200)).toMatchObject({ state: 'failed', stopped: true })
  core.stop(id(4))
  expect(written(core.claude(replay(stop)))[0].request.subtype).toBe('interrupt')
  const handed = written(core.claude(result('', 'error_during_execution')))
  expect(events.stop(id(2), 200)).toMatchObject({ state: 'failed', stopped: true })
  const three = send(3, 'Three')
  tell(core.claude(replay(handed[1]!.uuid)))
  expect(tell(core.claude(replay(three)))).toEqual(['working'])
})

test('a long child job heartbeat stays a status line the board accepts', () => {
  const { core, written } = host()
  const [message] = written(core.request({ id: id(1), state: 'queued', text: 'Work' }))
  core.claude(replay(message.uuid))
  const long = `Running ${'x'.repeat(300)}, 5 min`
  const [ack] = core.heartbeat(long).filter((action) => action.kind === 'ack')
  expect(ack?.kind).toBe('ack')
  const said = (ack as Extract<HostAction, { kind: 'ack' }>).message ?? ''
  expect(said.length).toBeLessThanOrEqual(280)
  expect(said).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/u)
  expect(core.heartbeat(long)).toEqual([])
  expect(core.heartbeat('Waiting on gate, 4 min')).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Waiting on gate, 4 min' },
  ])
})

test('a message asked after Stop is answered apart from the stopped turn', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Paint' }))
  core.claude(replay(first!.uuid))
  expect(written(core.stop(id(1)))[0].request.subtype).toBe('interrupt')
  const [after] = written(core.request({ id: id(2), state: 'queued', text: 'Then this' }))
  core.claude(replay(after!.uuid))
  const [again, ...more] = written(core.claude(result('Painted.')))
  expect(more).toEqual([])
  expect(again.message.content[0].text).toContain('Then this')
})

test('a message cut short with the work stopped before it comes back saying so, once', () => {
  const { core, written } = host()
  const words = (line: { message: { content: { text: string }[] } } | undefined) =>
    line!.message.content[0]!.text
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Paint' }))
  core.claude(replay(first!.uuid))
  core.stop(id(1))
  const [after] = written(core.request({ id: id(2), state: 'queued', text: 'Then this' }))
  expect(words(after)).not.toContain(after_stop_note)
  core.claude(replay(after!.uuid))
  const [again, ...more] = written(core.claude(result('', 'error_during_execution')))
  expect(more).toEqual([])
  expect(words(again)).toContain('Then this')
  expect(words(again)).toContain(after_stop_note)
  core.claude(replay(again!.uuid))
  core.claude(result('Done.'))
  const [next] = written(core.request({ id: id(3), state: 'queued', text: 'And now' }))
  expect(words(next)).not.toContain(after_stop_note)
})

test('a host note in a person turn keeps steps, words and heartbeats on their request', () => {
  const { core, written } = host()
  const [start] = written(core.request({ id: id(1), state: 'queued', text: 'Draw the map' }))
  core.claude(replay(start!.uuid))
  const [note] = written(core.own('Your drawer gave back the drawing. Draw it yourself now.'))
  core.claude(replay(note!.uuid))
  expect(core.claude({
    type: 'assistant',
    message: { id: 'msg_1', content: [{ type: 'text', text: 'I am drawing it myself.' }] },
  })).toEqual([])
  expect(core.claude({
    type: 'assistant',
    message: {
      id: 'msg_2',
      content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Run the unit tests' } }],
    },
  })).toEqual([
    { kind: 'ack', id: id(1), state: 'working', said: 'I am drawing it myself.' },
    { kind: 'ack', id: id(1), state: 'working', message: 'Run the unit tests' },
  ])
  expect(core.heartbeat('Waiting on gate, 3 min')).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Waiting on gate, 3 min' },
  ])
  expect(core.claude({ type: 'said', text: 'Still drawing.' })).toEqual([
    { kind: 'ack', id: id(1), state: 'working', said: 'Still drawing.' },
  ])
})

test('a message asked after Stop is answered when the stopped turn succeeds', () => {
  const { core, written, acks } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Paint' }))
  core.claude(replay(first!.uuid))
  expect(written(core.stop(id(1)))[0].request.subtype).toBe('interrupt')
  const [after] = written(core.request({ id: id(2), state: 'queued', text: 'Then this' }))
  core.claude(replay(after!.uuid))
  core.claude({ type: 'said', text: 'Working on it.' })
  const ended = core.claude(result('Done.'))
  expect(acks(ended).filter((action) => action.id === id(2))).toMatchObject([
    { kind: 'ack', id: id(2), state: 'updated', message: 'Done.' },
  ])
})

test('a host note in hand is sent again after the engine is stopped from outside', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  core.claude(replay(first.uuid))
  const note = 'Your drawer gave back the drawing. Draw it yourself now.'
  const [sent] = written(core.own(note))
  expect(sent.message.content[0].text).toBe(note)
  core.cut()
  const actions = core.returned()
  const texts = written(actions).map((line) => line.message.content[0].text as string)
  for (const action of actions) {
    if (action.kind !== 'recall') continue
    texts.push(...written(core.recalled(action.id, null)).map((line) =>
      line.message.content[0].text as string))
  }
  expect(texts.some((text) => text.includes(note))).toBe(true)
})

test('a drawing given back before Stop is still to be drawn', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Paint it' }))
  core.claude(replay(first!.uuid))
  const [note] = written(core.own('Your drawer gave back the drawing. Draw it yourself now.'))
  core.claude(replay(note!.uuid))
  expect(written(core.stop(id(1)))[0].request.subtype).toBe('interrupt')
  const ended = core.claude({ type: 'result', subtype: 'error_during_execution', result: '' })
  const texts = written(ended).map((line) => line.message.content[0].text as string)
  expect(texts.some((text) => text.includes('Your drawer gave back the drawing'))).toBe(true)
})

test('a drawing given back before a stopped turn succeeds is still drawn', () => {
  const { core, written } = host()
  const note = 'Your drawer gave back the drawing. Draw it yourself now.'
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Paint it' }))
  core.claude(replay(first!.uuid))
  const [back] = written(core.own(note))
  core.claude(replay(back!.uuid))
  expect(written(core.stop(id(1)))[0].request.subtype).toBe('interrupt')
  const ended = core.claude(result('Painted.'))
  const texts = written(ended).map((line) => line.message.content[0].text as string)
  expect(texts.some((text) => text.includes(note))).toBe(true)
})

test('a colored binding record in a tool step is screened before it is sent', async () => {
  const { leaked_text } = await import('./whiteboard_scope')
  const token = 'a'.repeat(64)
  const { core, written, acks } = host()
  const sent = core.request({ id: id(1), state: 'queued', text: 'Work' })
  core.claude(replay(written(sent)[0]!.uuid))
  const colored = `{ session: '\u001b[32m0123456789abcdef\u001b[39m', ` +
    `owner: '${'o'.repeat(128)}', token: '\u001b[32:1m${token}\u001b[39:0m', ` +
    `generation: '\u009b32mn1-${'b'.repeat(32)}\u009b39m' }`
  const [ack] = acks(core.claude({
    type: 'assistant',
    message: {
      content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls', description: colored } }],
    },
  }))
  const message = (ack as { message?: string }).message ?? ''
  expect(message).toContain(token)
  expect(leaked_text(message)).toBe(true)
})

test('an escaped colour-wrapped binding record in an engine answer is refused', () => {
  const token = 'a'.repeat(64)
  const colour = (value: string) => `\u001b[38:5:196m'${value}'\u001b[39m`
  const coloured =
    `{ session: ${colour('0123456789abcdef')}, owner: ${colour('reviewer')}, ` +
    `token: ${colour(token)}, generation: \u001b[38:5:196mundefined\u001b[39m }`
  expect(answer_text(JSON.stringify(coloured), false)).not.toContain(token)
  expect(answer_text('All 12 tests pass.', false)).toBe('All 12 tests pass.')
})
