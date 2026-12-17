import { expect, test } from 'bun:test'
import { agent_quiet_ms, type AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import {
  agents_listed,
  home_seen_keep,
  home_seen_read,
  names_words,
  since_words,
  waiting_split,
  work_words,
} from './home_summary'

const board = 'aaaaaaaaaa000001'
const now = Date.UTC(2026, 11, 17, 14, 0)

const ask = (who: string, state: Ask['state'], at_ms: number, id = who): Ask => ({
  board,
  id,
  title: `${who}'s`,
  state,
  who,
  page: null,
  page_name: null,
  at_ms,
  ended_ms: state === 'check' ? at_ms : null,
  seq: null,
  chat: null,
})

const agent = (name: string, step_ms: number, since_ms = step_ms): AgentNow => ({
  board,
  id: `m-${name.toLowerCase()}`,
  name,
  state: 'working',
  text: 'Reading',
  page: null,
  page_name: null,
  since_ms,
  step_ms,
})

test('names are said as a person says them', () => {
  expect(names_words(['Hazel'])).toBe('Hazel')
  expect(names_words(['Hazel', 'Rook'])).toBe('Hazel and Rook')
  expect(names_words(['Hazel', 'Rook', 'Fern'])).toBe('Hazel, Rook and Fern')
  expect(names_words(['Hazel', 'Rook', 'Fern', 'Moss'])).toBe('Hazel, Rook and 2 others')
  expect(names_words(['Hazel', 'Hazel'])).toBe('Hazel')
})

test('what came since the last visit is said by who, and a first visit counts what waits', () => {
  const seen = now - 60 * 60_000
  const waiting = [
    ask('Hazel', 'attention', now - 5 * 60_000),
    ask('Kestrel', 'check', now - 20 * 60_000),
    ask('Moss', 'check', now - 2 * 60 * 60_000),
  ]
  expect(since_words(waiting, seen, now)).toMatch(
    /^Since you were here at .+, Hazel asked you something and Kestrel answered\.$/,
  )
  expect(since_words(waiting.slice(2), seen, now)).toMatch(/^Nothing new since you were here/)
  expect(since_words(waiting, null, now)).toBe('One question and two answers wait for you.')
  expect(since_words([], null, now)).toBe('Nothing waits for you.')
})

test('the agents at work are counted, and one quiet past a quarter hour is named first', () => {
  const quiet = agent('Bramble', now - agent_quiet_ms - 60_000, now - 3 * agent_quiet_ms)
  const busy = agent('Linnet', now - 60_000, now - 10 * 60_000)
  expect(work_words([], now)).toBe('Nobody is at work.')
  expect(work_words([busy], now)).toBe('One agent is at work.')
  expect(work_words([busy, quiet], now)).toBe(
    'Two agents are at work. Bramble has gone quiet for 16 min.',
  )
  expect(agents_listed([busy, quiet], now).map((one) => one.name)).toEqual(['Bramble', 'Linnet'])
})

test('answers opened here fold away, questions never do', () => {
  const question = ask('Hazel', 'attention', now)
  const read = ask('Moss', 'check', now - 1)
  const fresh = ask('Kestrel', 'check', now - 2)
  const split = waiting_split([read, question, fresh], (one) => one !== read)
  expect(split.open).toEqual([question, fresh])
  expect(split.opened).toEqual([read])
})

test('the last visit is kept on the device', () => {
  const kept = new Map<string, string>()
  const storage = () =>
    ({
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
    }) as unknown as Storage
  expect(home_seen_read(storage)).toBeNull()
  home_seen_keep(now, storage)
  expect(home_seen_read(storage)).toBe(now)
  expect(home_seen_read(() => null)).toBeNull()
})
