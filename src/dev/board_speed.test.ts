import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { compare } from './board_speed'

// Keep first and return, status reads and both screens distinct. A missing row must fail
// the gate even if Playwright reported success (e.g. the benchmark wasn't enabled).
const sample = `Running 7 tests using 1 worker
paired {"shell_ms":120}
local {"shell_ms":175}
stage {"shell_ms":210}
paired {"pass":"first","board":"book","ready_ms":160}
paired {"picker":"first","first_ms":600,"all_ms":1722}
paired {"picker":"return","first_ms":22,"all_ms":72}
paired {"pass":"first","board":"archive","ready_ms":500,"live_bytes":200000}
paired {"pass":"return","board":"archive","ready_ms":400,"live_bytes":180000}
local {"pass":"first","board":"dense","ready_ms":120}
stage {"pass":"first","board":"dense","ready_ms":230,"after_gap_ms":30}
stage {"pass":"return","board":"dense","ready_ms":181,"after_gap_ms":40}
followed {"board":"book","stage_ms":225,"phone_ms":160}
followed {"board":"dense","stage_ms":231,"stage_gap_ms":155}
two windows single {"queued_ms":1}
two windows both {"pending":["/api/chat"],"queued_ms":3}
three windows all three {"pending":[],"queued_ms":5}
quick switches after four switches {"queued_ms":4}`

test('the actual gate matrix runs all seven journeys and all 21 measurements exactly once', () => {
  const source = readFileSync('.github/workflows/gate.yml', 'utf8')
  type Workflow = { jobs: { benchmark: { strategy: { matrix: { suite: string[] } } } } }
  const { suite } = (Bun.YAML.parse(source) as Workflow).jobs.benchmark.strategy.matrix
  const ran: string[] = []
  const parallel = suite.flatMap((group) => {
    let first: string[] = []
    return compare((revision, names) => {
      if (revision === 'main') {
        first = names
        ran.push(...names)
      } else expect(names).toEqual(first)
      return sample
    }, group)
  })
  expect(new Set(ran).size).toBe(7)
  expect(ran).toHaveLength(7)
  const names = (rows: typeof parallel) => rows.map((row) => row.name).sort()
  expect(names(parallel)).toEqual(names(compare(() => sample)))
  expect(parallel).toHaveLength(21)
  expect(() => compare(() => sample, 'unknown')).toThrow('Unknown')
})

test('a parallel comparison still confirms stalls on the same machine in reverse order', () => {
  const calls: string[] = []
  const rows = compare((revision, journeys) => {
    if (calls.length >= 2) expect(journeys).toEqual(['board latency on stage'])
    calls.push(revision)
    return revision === 'main' ? sample : sample.replace(':30}', ':1021}')
  }, 'presentation')
  expect(calls).toEqual(['main', 'candidate', 'candidate', 'main'])
  expect(rows.filter((row) => row.failed).map((row) => row.name))
    .toEqual(['stage first dense after_gap_ms'])
  expect(() => compare(() => sample.replace(':30}', ':null}'), 'presentation')).toThrow('invalid')
})

test('one pass each within the larger of the absolute and relative allowances', () => {
  const calls: string[] = []
  const results = compare((revision) => {
    calls.push(revision)
    if (revision === 'main') return sample
    return sample.replace('600', '840').replace('200000', '230000').replace('225', '425')
  })
  expect(calls).toEqual(['main', 'candidate'])
  expect(results.every((row) => !row.failed)).toBe(true)
})

test('confirm only slow cases in reverse order, tolerate one isolated outlier', () => {
  const calls: string[] = []
  const results = compare((revision, journeys) => {
    calls.push(revision)
    if (calls.length > 2) expect(journeys).toEqual(['paired phone with following stage'])
    return calls.length === 2 ? sample.replace('225', '1300') : sample
  })
  expect(calls).toEqual(['main', 'candidate', 'candidate', 'main'])
  expect(results.every((row) => !row.failed)).toBe(true)
})

test('either main sample can establish normal variation, even with both candidates slower', () => {
  let runs = 0
  const results = compare((revision) => {
    if (revision === 'candidate') return sample.replace('600', '841')
    return ++runs === 1 ? sample : sample.replace('600', '700')
  })
  expect(results.every((row) => !row.failed)).toBe(true)
})

test('a repeated increase in bytes, frame gap or connection wait fails the gate', () => {
  const results = compare((revision) => {
    if (revision === 'main') return sample
    return sample.replace('200000', '230001').replace(':30}', ':1021}')
      .replace(':3}', ':5480}').replace(':4}', ':4888}')
  })
  expect(results.filter((row) => row.failed).map((row) => row.name)).toEqual([
    'paired first archive live_bytes',
    'stage first dense after_gap_ms',
    'two windows both queued_ms',
    'quick switches after four switches queued_ms',
  ])
})

test('opening a new document is timed separately from later frame gaps', () => {
  const results = compare((revision) => {
    if (revision === 'main') return sample
    return sample.replace('shell_ms":120', 'shell_ms":500')
      .replace('shell_ms":175', 'shell_ms":600').replace('shell_ms":210', 'shell_ms":780')
  })
  expect(results.filter((row) => row.failed).map((row) => row.name)).toEqual([
    'paired shell_ms', 'local shell_ms', 'stage shell_ms',
  ])
})

test('fail on ambiguous, absent or invalid measurements', () => {
  expect(() => compare(() => sample + '\n' + sample)).toThrow('Duplicate')
  expect(() => compare(() => '7 skipped')).toThrow('Missing')
  expect(() => compare(() => sample.replace('225', 'null'))).toThrow('invalid')
})

test('a fast first visit cannot hide a slow return or repeated thumbnail export', () => {
  const results = compare((revision) => {
    if (revision === 'main') return sample
    return sample.replace(':400,', ':1500,').replace(':72}', ':1722}').replace(':181,', ':988,')
  })
  expect(results.filter((row) => row.failed).map((row) => row.name)).toEqual([
    'paired return archive ready_ms',
    'paired picker return all_ms',
    'stage return dense ready_ms',
  ])
})

test('a fast return can still stall while making the missing page picture', () => {
  const calls: string[][] = []
  const results = compare((revision, journeys) => {
    calls.push(journeys)
    if (revision === 'main') return sample
    return sample.replace('"after_gap_ms":40', '"after_gap_ms":360')
  })
  expect(results.filter((row) => row.failed).map((row) => row.name)).toEqual([
    'stage return dense after_gap_ms',
  ])
  const stage = ['board latency on stage']
  expect(calls).toEqual([[], [], stage, stage])
})

test('compare every thumbnail, the following stage and the third window too', () => {
  const results = compare((revision) => {
    if (revision === 'main') return sample
    return sample.replace('1722', '5500').replace('231', '1300')
      .replace('155', '450').replace(':5}', ':4000}')
  })
  expect(results.filter((row) => row.failed).map((row) => row.name)).toEqual([
    'paired picker first all_ms',
    'followed dense stage_ms',
    'followed dense stage_gap_ms',
    'three windows all three queued_ms',
  ])
})
