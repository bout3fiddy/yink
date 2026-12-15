// Match the Rust joiner's held bytes, early parts and output after every admitted history.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { graph } from './edges'

const { paths, states, outgoing, edges } = await graph('Frames')
const histories: string[] = []
const expected: string[] = []
const actions = new Set<string>()
assert.equal(paths.size, 1)
for (const [from, path] of paths) {
  for (const { action, to } of outgoing.get(from)!) {
    actions.add(action)
    const next = [...path, action]
    if (!paths.has(to)) paths.set(to, next)
    const { held, early, effect, emitted } = states.get(to)!
    assert(Array.isArray(held))
    histories.push(next.join(' '))
    expected.push([...held, early, effect, emitted].join(' '))
  }
}
assert.equal(actions.size, 15)
assert.equal(paths.size, states.size)
execFileSync('rustc', [
  '--edition=2021', '--cfg', 'rtc_model', import.meta.dir + '/frames.rs', '-o', 'check_frames',
])
const result = execFileSync('./check_frames', { input: histories.join('\n'), encoding: 'utf8' })
const actual = result.trimEnd().split('\n')
assert.equal(actual.length, edges)
expected.forEach((effect, i) => assert.equal(actual[i], effect, histories[i]))
console.log('Frames matched', paths.size, 'states and', edges, 'labeled transitions')
