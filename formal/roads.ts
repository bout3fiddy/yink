// Recreate each Route decision with the real request and response framing.
// Meetings, elapsed time and the first line loss are controlled by the fixture.
import { strict as assert } from 'node:assert'
import { line_fixture, tick } from '../src/client/direct_line_fixture'
import { DirectRoad } from '../src/client/direct_road'
import { handshake_carries } from '../src/shared/handshake_carries'
import { graph } from './edges'

const { states, outgoing } = await graph('Roads')
let decisions = 0
for (const [id, actions] of outgoing) {
  for (const { action, to } of actions) {
    if (action !== 'Route') continue
    const { line, direct, verb, tries } = states.get(id)!
    const expected = states.get(to)!
    const method = verb === 'read' ? 'GET' : 'POST'
    const path = '/api/boards'
    let now = 100_000
    let drop: (() => void) | undefined
    let asked = 0
    let carried = false
    const lines: ReturnType<typeof line_fixture>[] = []
    const road = new DirectRoad({
      origin: 'https://handshake.example',
      now_ms: () => now,
      wait: () => new Promise(() => {}),
      fetch: async (url, init) => {
        asked++
        carried = !direct || handshake_carries(init!.method!, String(url))
        return new Response('handshake', { status: carried ? 200 : 403 })
      },
      meet: async (ended) => {
        const lose = tries === 1 && !lines.length
        if (!lose && line === 'blocked') return { why: 'no_way_between' }
        if (!lose && line !== 'open') return { unmet: line === 'off' ? 'off' : 'now' }
        const made = line_fixture()
        lines.push(made)
        if (lose) {
          made.board.answer = () => {}
          drop = () => { made.cut(); ended() }
        }
        return { line: made.line, close: made.cut, took_ms: 1 }
      },
    })
    const reply = road.fetch(path, { method }).then(
      (response) => response.text(),
      (error: unknown) => { if (expected.path !== 'refused') throw error; assert(error instanceof TypeError); return 'refused' },
    )
    if (tries) {
      await tick()
      assert.equal(lines[0]!.seen.length, 1)
      now += 60_000
      drop!()
    }
    const result = await reply
    assert.equal(result === path ? 'line' : result, expected.path)
    assert.equal(carried, expected.carried)
    assert.equal(asked, Number(expected.path === 'handshake'))
    assert.deepEqual(lines.flatMap((l) => l.seen.map((x) => x.method)),
      Array(Number(tries) + Number(expected.path === 'line')).fill(method))
    decisions++
  }
}
assert.equal(decisions, 24)
console.log('Roads matched', decisions, 'routing decisions')
