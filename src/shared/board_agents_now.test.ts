import { expect, test } from 'bun:test'
import {
  agent_pace,
  agent_quiet_ms,
  agents_now_max,
  agents_now_merge,
  agents_now_valid,
  board_agents_now,
  type AgentAsked,
} from './board_agents_now'

const board = 'aaaaaaaaaa000001'
const member = (n: number, label: string) => ({
  id: `m-${'a'.repeat(16)}-${n}`,
  label,
})
const [sorrel, bramble, folio, pip] = ['Sorrel', 'Bramble', 'Folio', 'Pip'].map((name, n) =>
  member(n + 1, name),
)
const held = (who: { id: string }, at: number, more: Partial<AgentAsked> = {}): AgentAsked => ({
  state: 'working',
  created_at_ms: at,
  claim: { id: who.id },
  ...more,
})

test('an agent asks, works or is idle, and one that left is not told of', () => {
  const events = [
    held(sorrel!, 100, {
      question: { text: 'May I push the fix to main?' },
      message: 'Fixing',
    }),
    held(bramble!, 50, { state: 'updated', message: 'Done long ago.' }),
    held(bramble!, 200, {
      message: 'Building',
      steps: [
        { text: 'Reading the code', at_ms: 250 },
        { text: '**Running** the browser tests\nmore', at_ms: 260 },
      ],
      page: 'page:home',
      page_name: 'Home Page',
    }),
    held(pip!, 300, { message: 'Was drawing when it left' }),
  ]
  const present = (id: string) => id !== pip!.id
  const agents = board_agents_now(board, [sorrel!, bramble!, folio!, pip!], present, events)

  expect(agents.map(({ name, state, text }) => [name, state, text])).toEqual([
    ['Sorrel', 'asks', 'May I push the fix to main?'],
    ['Bramble', 'working', 'Running the browser tests'],
    ['Folio', 'idle', ''],
  ])
  expect(agents[1]).toMatchObject({
    page: 'page:home',
    page_name: 'Home Page',
    since_ms: 200,
    step_ms: 260,
  })
  expect(agents[2]).toMatchObject({
    page: null,
    page_name: null,
    since_ms: 0,
    step_ms: 0,
  })
  expect(agents_now_valid(agents)).toBe(true)
})

test('a question already answered is work again, and words fall back to the status', () => {
  const question = { text: 'May I?', chosen: 0 }
  const events = [held(sorrel!, 10, { question, message: 'Pushing' })]
  const [agent] = board_agents_now(board, [sorrel!], () => true, events)
  expect(agent).toMatchObject({ state: 'working', text: 'Pushing' })
})

test('whoever asks comes first, then the longest at work, then the idle, and few enough', () => {
  type Who = { id: string; label: string }
  const at = (who: Who, state: 'asks' | 'working' | 'idle', ms: number) => ({
    board,
    id: who.id,
    name: who.label,
    state,
    text: '',
    page: null,
    page_name: null,
    since_ms: ms,
    step_ms: ms,
  })
  const merged = agents_now_merge([
    at(folio!, 'idle', 0),
    at(bramble!, 'working', 500),
    at(pip!, 'working', 100),
    at(sorrel!, 'asks', 900),
  ])
  expect(merged.map((agent) => agent.name)).toEqual(['Sorrel', 'Pip', 'Bramble', 'Folio'])

  const crowd = { length: agents_now_max + 5 }
  const many = Array.from(crowd, (_, n) => at(member(n + 1, `A${n}`), 'idle', 0))
  expect(agents_now_merge(many)).toHaveLength(agents_now_max)
})

test('what a page is sent is checked whole', () => {
  const good = board_agents_now(board, [folio!], () => true, [])
  expect(agents_now_valid(good)).toBe(true)
  expect(agents_now_valid([...good, ...good])).toBe(false)
  expect(agents_now_valid([{ ...good[0], state: 'napping' }])).toBe(false)
  expect(agents_now_valid([{ ...good[0], text: 'two\nlines' }])).toBe(false)
  expect(agents_now_valid([{ ...good[0], name: '' }])).toBe(false)
  expect(agents_now_valid('agents')).toBe(false)
  expect(agents_now_valid([null])).toBe(false)
})

test('an agent at work with no step for a quarter of an hour may be stuck', () => {
  const now = 10 * agent_quiet_ms
  const working = {
    state: 'working' as const,
    step_ms: now - agent_quiet_ms + 1,
  }
  expect(agent_pace(working, now)).toBe('working')
  expect(agent_pace({ ...working, step_ms: now - agent_quiet_ms }, now)).toBe('quiet')
  expect(agent_pace({ state: 'asks', step_ms: 1 }, now)).toBe('working')
  expect(agent_pace({ state: 'idle', step_ms: 0 }, now)).toBe('working')
})

test('a held request is work from when it was sent, and a question stays in front', () => {
  const received = held(sorrel!, 100, {
    state: 'received',
    steps: [{ text: 'Reading the sketch', at_ms: 110 }],
    page: 'page:home',
    page_name: 'Home Page',
  })
  const [working] = board_agents_now(board, [sorrel!], () => true, [received])
  expect(working).toMatchObject({
    state: 'working',
    text: 'Reading the sketch',
    page: 'page:home',
    page_name: 'Home Page',
    since_ms: 100,
    step_ms: 110,
  })

  const exposed = held(sorrel!, 200, { state: 'queued' })
  const [waiting] = board_agents_now(board, [sorrel!], () => true, [exposed])
  expect(waiting).toMatchObject({ state: 'working', since_ms: 200, step_ms: 200 })

  const asking = held(sorrel!, 300, {
    question: { text: 'May I draw here?' },
    message: 'Waiting',
  })
  const later = held(sorrel!, 400, { state: 'received' })
  const [agent] = board_agents_now(board, [sorrel!], () => true, [asking, later])
  expect(agent).toMatchObject({
    state: 'asks',
    text: 'May I draw here?',
    since_ms: 300,
    step_ms: 300,
  })
})
