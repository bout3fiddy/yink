// Manual conformance check for Requests.tla. Enumerate successors from the real
// journal by replaying a shortest path on fresh disks. Compare both directions.
// A disabled operation may refuse or stutter. A change must match its named
// transition, even if a different operation would reach the same endpoint.
import { strict as assert } from 'node:assert'
import { BoardEvents, type HandoffCut } from '../src/server/board_events'
import { envelope_encode } from '../src/server/storage'
import { type BoardEvent, event_state_terminal } from '../src/shared/whiteboard'
import { SimulatedDisk } from '../src/simulation/simulated_disk'

type Graph = Map<string, Set<string>>

// TLC writes each node as a DOT label with one assignment per line. Ignore
// fingerprints, field order, colors and action names. Fail closed on format drift.
function label_key(label: string): string {
  function field(name: string, line = label) {
    const value = line.match(new RegExp(name + ' (?:=|[|]->) "?([a-zA-Z0-9]+)'))?.[1]
    if (!value) throw Error('Missing ' + name + ' in ' + line)
    return value
  }

  function record(key: string) {
    const line = label.split('\n').find((entry) => entry.includes(key + ' = ['))
    if (!line) throw Error('Missing ' + key)
    return ['phase', 'draft', 'question'].map((name) => field(name, line)).join('/')
  }
  return [record('disk'), record('view'), field('change'), field('answers'), field('checked')]
    .join(' ')
}

function graph_read(dot: string): Graph {
  const keys = new Map<string, string>()
  const graph: Graph = new Map()
  for (const line of dot.split('\n')) {
    const node = line.match(/^(-?\d+) \[label=("(?:[^"\\]|\\.)*")/)
    if (!node) continue
    const key = label_key(JSON.parse(node[2]!))
    keys.set(node[1]!, key)
    assert(!graph.has(key), 'projection merged two distinct TLC states')
    graph.set(key, new Set())
  }
  assert(graph.size > 1, 'no TLC graph')
  for (const edge of dot.matchAll(/^(-?\d+) -> (-?\d+) \[label="(\w+)"/gm)) {
    const from = keys.get(edge[1]!)
    const to = keys.get(edge[2]!)
    assert(from && to, 'unnamed endpoint')
    graph.get(from)!.add(edge[3]!.toLowerCase() + ' ' + to)
  }
  return graph
}

const id = '1'.repeat(36)
const hash = '0'.repeat(16)
const question = { key: '2'.repeat(36), text: 'Which?', choices: ['Left', 'Right'] }
const truth = (value: boolean) => value ? 'TRUE' : 'FALSE'

function phase(e: BoardEvent) {
  if (e.interrupted) return 'interrupted'
  if (e.stopped) return 'stopped'
  if (e.kind === 'interpret_request') return 'retired'
  if (e.state === 'queued') return e.unpolled ? 'fresh' : 'exposed'
  return e.state
}

function record(e: BoardEvent) {
  const q = !e.question ? 'none' : e.question.chosen === undefined ? 'pending' : 'chosen'
  return [phase(e), truth(e.draft !== undefined), q].join('/')
}

class Run {
  disk = new SimulatedDisk()
  journal = BoardEvents.open(this.disk)
  change = 'none'
  cut?: HandoffCut

  constructor() {
    this.journal.queue('sketch_notify', hash, 0, id)
  }

  key() {
    const disk = BoardEvents.read(this.disk).chat().events[0]!
    const { events, answers_count } = this.journal.chat()
    const view = events[0]!
    return [record(disk), record(view), this.change, answers_count,
      truth(view.checked_at_ms !== undefined)].join(' ')
  }

  // The registry commits first. Restart and recovery are separate so the
  // checker can observe the point between opening the journal and serving it.
  actions() {
    const e = this.journal.chat().events[0]!
    const restart = () => { this.journal = BoardEvents.read(this.disk) }
    const check = () => this.journal.check(id, e.checked_at_ms === undefined, 10)
    if (this.change !== 'none') {
      if (e.interrupted) {
        const flush = () => this.journal.queue('sketch_notify', hash, 1, '3'.repeat(36))
        const written = BoardEvents.read(this.disk).chat().events[0]!.interrupted
        return { restart, check, ...(!written && { flush }) }
      }
      const recover = () => {
        if (this.change === 'remove') this.journal.reconcile([])
        else this.journal.apply_handoff(this.cut!)
      }
      return { restart, recover }
    }
    const held = !e.unpolled && !event_state_terminal(e.state)
    return {
      restart, check,
      ...(held && {
        remove: () => { this.change = 'remove' },
        handoff: () => {
          this.cut = this.journal.handoff().cut
          this.change = 'handoff'
        },
      }),
      ...(!event_state_terminal(e.state) && { retire: () => this.retire(e) }),
      expose: () => this.journal.stream_next(new Set()),
      receive: () => this.journal.ack(id, 'received'),
      work: () => this.journal.ack(id, 'working'),
      draft: () => this.journal.ack(id, 'working', undefined, undefined, undefined, 'Partial'),
      ask: () => this.journal.question(id, 'initial', {
        ...question, key: e.question?.key === question.key ? '4'.repeat(36) : question.key,
      }),
      choose: () => this.journal.choose(id, e.question?.key ?? question.key, 0),
      answer: () => this.journal.ack(id, 'updated', 'Done'),
      fail: () => this.journal.ack(id, 'failed', 'Failed'),
      stop: () => this.journal.stop(id, 10),
    }
  }

  // Synthetic upgrade input. The current server no longer creates this kind.
  retire(e: BoardEvent) {
    const events = [{ ...e, kind: 'interpret_request' }]
    const payload = new TextEncoder().encode(JSON.stringify({ events, retired_through_ms: -1 }))
    this.disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
    this.journal = BoardEvents.open(this.disk)
  }
}

function replay(path: string[]) {
  const run = new Run()
  for (const step of path) {
    const actions: Record<string, (() => unknown) | undefined> = run.actions()
    actions[step]!()
  }
  return run
}

const graph = graph_read(await Bun.file(process.argv[2]!).text())
const paths = new Map<string, string[]>([[new Run().key(), []]])
let edges = 0
for (const [from, path] of paths) {
  const expected = graph.get(from)
  assert(expected, 'unexpected state after ' + path.join(' '))
  const found = new Set<string>()
  for (const step of Object.keys(replay(path).actions())) {
    const next = [...path, step]
    const to = replay(next).key()
    const edge = step + ' ' + to
    if (from === to && !expected.has(edge)) continue
    assert(expected.has(edge), next.join(' ') + ' reached unexpected ' + to)
    found.add(edge)
    if (!paths.has(to)) paths.set(to, next)
  }
  assert.deepEqual(found, expected, 'successors after ' + path.join(' '))
  edges += found.size
}
assert.equal(paths.size, graph.size, 'TLC states unreachable by the adapter')
console.log('BoardEvents matched', paths.size, 'states and', edges, 'labeled transitions')
