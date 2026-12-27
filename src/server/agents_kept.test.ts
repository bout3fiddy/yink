// What an agent host says of itself is committed whole when it says something new of itself.
// It says the same model, level and gauges again at every (re)listen, so that must leave the
// held file alone rather than commit the same words anew.

import { expect, test } from 'bun:test'
import type { AgentGauges } from '../shared/agent_gauges'
import { kept_write, type AtWorkKept, type Kept } from './agents_kept'

const session = 'b-0123456789abcdef'
const member = 'm-0123456789abcdef-1'

const work = (model: string) =>
  new Map([[session, new Map([[member, { agent: 'Claude', model } as AtWorkKept]])]])

const gauges = (memory: number) =>
  new Map([[session, new Map([[member, { model: 'claude-opus-5-5', memory } as AgentGauges]])]])

function recording_kept() {
  const writes: string[] = []
  let stored: string | null = null
  const kept: Kept = {
    read: () => stored,
    write: (text) => {
      writes.push(text)
      stored = text
    },
  }
  return { kept, writes }
}

test('the kept file is written again only when what is kept of an agent changed', () => {
  const { kept, writes } = recording_kept()

  kept_write(kept, work('opus'), gauges(40))
  kept_write(kept, work('opus'), gauges(40))
  expect(writes).toHaveLength(1)
  kept_write(kept, work('sonnet'), gauges(40))
  expect(writes).toHaveLength(2)
  kept_write(kept, work('sonnet'), gauges(70))
  kept_write(kept, work('sonnet'), gauges(70))
  expect(writes).toHaveLength(3)
  expect(JSON.parse(writes[2]!)).toEqual({
    work: { [session]: { [member]: { agent: 'Claude', model: 'sonnet' } } },
    gauged: { [session]: { [member]: { model: 'claude-opus-5-5', memory: 70 } } },
  })

  // A store that cannot be read is still written to: the write itself says whether it worked.
  const unreadable: Kept = {
    read: () => {
      throw new Error('the store is closed')
    },
    write: (text) => writes.push(text),
  }
  kept_write(unreadable, work('sonnet'), gauges(70))
  expect(writes).toHaveLength(4)
})
