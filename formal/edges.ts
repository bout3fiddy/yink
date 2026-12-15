// Independent projections of real implementations. Each named edge is run
// from a shortest history. Require every variable and every action to match.
import { strict as assert } from 'node:assert'

type State = Record<string, boolean | string | number | number[] | string[]>
export type Machine = {
  close?(): void
  read(): State
  actions: Record<string, () => unknown>
}

function decode(label: string): State {
  const values: State = {}
  for (const line of label.split('\n')) {
    const match = line.match(/^\/\\ (\w+) = (.*)$/)
    assert(match, 'unexpected TLC variable ' + line)
    const value = match[2]!
    if (value.startsWith('<<') && value.endsWith('>>')) {
      values[match[1]!] = JSON.parse('[' + value.slice(2, -2) + ']')
      continue
    }
    if (/^\{[\d, ]*\}$/.test(value)) {
      values[match[1]!] = JSON.parse('[' + value.slice(1, -1) + ']')
      continue
    }
    values[match[1]!] = value === 'TRUE' ? true : value === 'FALSE' ? false : JSON.parse(value)
  }
  return values
}

export async function graph(name: string) {
  const dot = await Bun.file(name + '.dot').text()
  const states = new Map<string, State>()
  const outgoing = new Map<string, { action: string; to: string }[]>()
  const paths = new Map<string, string[]>()
  for (const line of dot.split('\n')) {
    const node = line.match(/^(-?\d+) \[label=("(?:[^"\\]|\\.)*")/)
    if (!node) continue
    const id = node[1]!
    states.set(id, decode(JSON.parse(node[2]!)))
    outgoing.set(id, [])
    if (line.includes('style = filled')) paths.set(id, [])
  }
  let edges = 0
  for (const line of dot.split('\n')) {
    if (!line.includes(' -> ')) continue
    const edge = line.match(/^(-?\d+) -> (-?\d+) \[label="(\w+(?:\(\d+\))?)"/)
    assert(edge, 'unrecognized edge ' + line)
    outgoing.get(edge[1]!)!.push({ action: edge[3]!, to: edge[2]! })
    edges++
  }
  assert(edges >= states.size && states.size > 1)
  return { paths, states, outgoing, edges }
}

export async function compare(name: string, start: () => Machine) {
  const { paths, states, outgoing, edges } = await graph(name)
  assert.equal(paths.size, 1)
  const seen = new Set<string>()
  for (const [from, path] of paths) {
    for (const { action, to } of outgoing.get(from)!) {
      const run = start()
      for (const step of path) await run.actions[step]!()
      assert.deepEqual(run.read(), states.get(from), name + ' before ' + path.join(' '))
      await run.actions[action]!()
      const next = [...path, action]
      assert.deepEqual(run.read(), states.get(to), name + ' after ' + next.join(' '))
      if (!paths.has(to)) paths.set(to, next)
      seen.add(action)
      run.close?.()
    }
  }
  assert.equal(paths.size, states.size)
  const initial = start()
  initial.close?.()
  assert.deepEqual(seen, new Set(Object.keys(initial.actions)), 'unused adapter action')
  console.log(name, 'matched', paths.size, 'states and', edges, 'labeled transitions')
}
