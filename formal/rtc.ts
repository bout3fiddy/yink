// Compare every edge and its effect to the same Rust reducer as the peer.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { graph } from './edges'

const { paths, states, outgoing, edges } = await graph('Rtc')
const histories: string[] = []
const expected: string[] = []
const actions = new Set<string>()
assert.equal(paths.size, 1)
for (const [from, path] of paths) {
  const edges = outgoing.get(from)!
  assert.equal(new Set(edges.map((edge) => edge.action)).size, 12)
  for (const { action, to } of edges) {
    actions.add(action)
    const next = [...path, action]
    if (!paths.has(to)) paths.set(to, next)
    histories.push(next.join(' '))
    let id = paths.keys().next().value!
    for (const name of next) {
      id = outgoing.get(id)!.find((edge) => edge.action === name)!.to
      const { phase, lanes, effect, fault } = states.get(id)!
      assert.equal(fault, 'None')
      assert(Array.isArray(lanes))
      expected.push([phase, ...lanes, effect].join(' '))
    }
  }
}
assert.equal(actions.size, 12)
assert.equal(paths.size, states.size)
execFileSync('rustc', [
  '--edition=2021', '--cfg', 'rtc_model', import.meta.dir + '/rtc.rs', '-o', 'check_rtc',
])
const result = execFileSync('./check_rtc', { input: histories.join('\n'), encoding: 'utf8' })
assert.deepEqual(result.trimEnd().split('\n'), expected)
console.log('Rtc matched', paths.size, 'states and', edges, 'labeled transitions')
