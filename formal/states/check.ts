import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { catalog, step, type Behavior, type Phase } from './catalog'

// Audit at 7cb9aaa6. The gaps were already explicit or a derived view.
const areas = { A: 25, B: 18, C: 21, D: 13, F: 19, G: 18, M: 20, N: 40,
  P: 22, Q: 15, R: 16, S: 14, U: 5, V: 22, W: 7 }
// F15 and F16 went with the packs feature; R03 and R04 went with presentation mode.
const excluded = ['Q02', 'F07', 'F14', 'G01', 'G10', 'P14', 'F15', 'F16', 'R03', 'R04']
const expected = Object.entries(areas).flatMap(([area, last]) =>
  Array.from({ length: last }, (_, n) => area + String(n + 1).padStart(2, '0')),
).filter(id => !excluded.includes(id))
assert.deepEqual(Object.keys(catalog).sort(), expected)
// Every audited operation has exactly one row pointing to its runtime decision.
// Extra references in explanatory prose don't count as ownership.
const maps = ['service', 'network_service', 'composer', 'interface', 'architecture']
const mapped = maps.flatMap(name => {
  const doc = readFileSync(resolve(import.meta.dir, name + '.md'), 'utf8')
  return Array.from(doc.matchAll(/^\| ([A-Z]\d{2}) \|/gm), match => match[1]!)
})
assert.deepEqual(mapped.sort(), expected, 'missing, unknown or duplicate owner rows')

const ids = Object.keys(catalog) as Behavior[]
let phases = 0
let edges = 0

function visit<K extends Behavior>(id: K) {
  const { initial, states, source } = catalog[id]
  assert(existsSync(resolve(import.meta.dir, '../..', source)), id + ' refers to ' + source)
  const reachable = new Set([initial as Phase<K>])
  for (const phase of reachable) {
    assert(Object.hasOwn(states, phase), id + ' unknown phase ' + phase)
    const transitions = (states as Record<string, Record<string, string>>)[phase]!
    for (const event of Object.keys(transitions)) {
      const next = step(id, phase, event)
      assert(next && Object.hasOwn(states, next), id + ' unknown destination ' + next)
      reachable.add(next)
      edges++
    }
  }
  assert.deepEqual([...reachable].sort(), Object.keys(states).sort(), id + ' unreachable phases')
  phases += reachable.size
}
for (const id of ids) visit(id)
console.log(ids.length, 'behaviors,', phases, 'phases and', edges, 'transitions')

// These traces assert outcomes independently of the table. Include both
// rejection and recovery, especially where a visible screen hides a wait.
function path<K extends Behavior>(id: K, events: string, last: Phase<K> | null) {
  let phase: Phase<K> | null = catalog[id].initial as Phase<K>
  for (const event of events.split(' ')) {
    assert(phase, id + ' refused an earlier event in ' + events)
    phase = step(id, phase, event)
  }
  assert.equal(phase, last, id + ' ' + events)
}
path('B07', 'remove prune unlink restart prune unlink clear', 'absent')
path('Q01', 'deliver first_dropped handoff', 'fresh')
path('Q01', 'deliver ack handoff', 'interrupted')
path('A10', 'takes stopped late_context', 'cancelled')
path('A12', 'send stop echo result', 'stopped')
path('A13', 'enqueue unreachable retry response newer exhausted latest', 'idle')
path('A19', 'found eligible removed', null)
path('A19', 'found eligible lost removed', 'retired')
path('D12', 'accept uncertain committed retry', 'accepted')
path('D12', 'accept uncertain committed refused', null)
path('C10', 'dispatch ambiguous edit matched_poll', 'accepted')
path('F05', 'publish local foreign echo', 'current')
path('F05', 'publish local foreign foreign newer apply', 'current')
path('F05', 'publish local foreign failed apply', 'current')
path('F05', 'publish local foreign stop apply', null)
path('F13', 'down reorder click', 'opened')
path('G04', 'down move second first_lift last_lift', 'free')
path('G04', 'down move second tap', null)
path('M07', 'cancel admit', null)
path('N26', 'remainder last observed', 'usable')
path('N32', 'ask return cancel_last timeout', 'reconnecting')
path('P19', 'partial observed leave owned', null)
path('R06', 'edit quiet ready stale', 'waiting')
path('S12', 'propose apply stale approved', null)
path('U05', 'launch stalled expired', 'idle')
path('V04', 'press discard late_mic', 'idle')
path('W06', 'enter pause leave enter', 'paused')
