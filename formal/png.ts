import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { graph } from './edges'

const { paths, states, outgoing, edges } = await graph('Png')
const histories: string[] = []
const expected: string[] = []
for (const [from, steps] of outgoing) {
  const { source, target, read, first, second } = states.get(from)!
  assert.equal(steps.length, 1)
  const { action, to } = steps[0]!
  assert.equal(action, source === read ? 'Done' : 'Step')
  const after = states.get(to)!
  histories.push([source, target, read, first, second].join(' '))
  expected.push([after.read, after.written, after.held, after.first, after.second].join(' '))
}
assert.equal(paths.size, 136)
assert.equal(histories.length, edges)
execFileSync('rustc', ['--edition=2021', import.meta.dir + '/png.rs', '-o', 'check_png'])
const result = execFileSync('./check_png', { input: histories.join('\n'), encoding: 'utf8' })
assert.deepEqual(result.trimEnd().split('\n'), expected)
console.log('Png matched', states.size, 'states and', edges, 'labeled transitions')
