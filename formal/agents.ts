// Ask the production wait detector about every permitted and refused destination
// in every five-agent TLC state. A board can repeat a member id from another board.
import { strict as assert } from 'node:assert'
import { ask_waits_on_asker, type AgentPlace } from '../src/server/ask_waits'
import type { Asked } from '../src/shared/whiteboard'

const dot = await Bun.file('Agents.dot').text()
const states = new Map<string, number[]>()
const permitted = new Set<string>()
for (const line of dot.split('\n')) {
  const match = line.match(/^(-?\d+) \[label=.*waits = <<([0-9, ]+)>>/)
  if (match) states.set(match[1]!, match[2]!.split(', ').map(Number))
  const edge = line.match(/^(-?\d+) -> -?\d+ \[label="Ask\((\d+),(\d+)\)"/)
  if (edge) permitted.add(edge[1] + '/' + edge[2] + '/' + edge[3])
}
assert(states.size > 1 && permitted.size > 1)
let cases = 0
for (const [id, waits] of states) {
  const agents = waits.map((_, i) => ({
    member: 'm-' + String(Math.floor(i / 2)).padStart(16, '0') + '-1',
    board: String(1 + i % 2).repeat(16),
  }))
  const held = new Map<AgentPlace, { asked: Asked }[]>(agents.map((a) => [a, []]))
  for (const [i, j] of waits.entries()) {
    if (!j) continue
    const a = agents[i]!
    const b = agents[j - 1]!
    const by = { id: a.member, label: 'From' }
    const to = { id: b.member, label: 'To' }
    const board = a.board === b.board ? undefined : a.board
    held.get(b)!.push({ asked: { by, to, board, hops: 1 } })
  }
  function holding(agent: AgentPlace) {
    const found = agents.find((a) => a.board === agent.board && a.member === agent.member)!
    return held.get(found)!
  }
  for (const [i, from] of agents.entries()) {
    if (waits[i]) continue
    for (const [j, to] of agents.entries()) {
      if (from === to) continue
      const key = id + '/' + (i + 1) + '/' + (j + 1)
      const allowed = !ask_waits_on_asker(from, to, holding)
      assert.equal(allowed, permitted.delete(key), waits.join(',') + ': ' + key)
      cases++
    }
  }
}
assert.equal(permitted.size, 0)
console.log('Agents matched', states.size, 'states and', cases, 'wait decisions')
