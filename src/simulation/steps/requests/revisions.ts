// What an agent put on a board. Check the names and revision it got back. When the person then
// takes back a revision, the records it added must disappear and those it deleted must return.

import type { Json } from '../../world/effects'
import type { World } from '../../world/world'
import { fields_check, record, type Observer } from './receipts'
import type { Rule } from './watch'

type Changes = { added: string[]; removed: string[] }
const check = 'what was drawn stays as drawn'
const revisions_max = 64

// Each placeholder names one new shape, page or binding. The next edit needs its own hash.
function named(world: Observer, adds: unknown[], answer: Json): string[] {
  const { minted, hashes } = answer
  const pairs = Array.isArray(minted) ? minted.filter(record) : []
  const ids = pairs.map(({ id }) => id).filter((id): id is string => typeof id === 'string')
  const asked = new Set(adds.filter(record).map(({ id }) => id))
  const same = Array.isArray(minted) && minted.length === adds.length &&
    ids.length === adds.length && new Set(ids).size === adds.length && record(hashes) &&
    pairs.every(({ placeholder, id }) => typeof placeholder === 'string' &&
      typeof id === 'string' && asked.delete(placeholder) && !id.includes(':new-') &&
      id.startsWith(placeholder.split(':')[0] + ':') && typeof hashes[id] === 'string')
  world.comparison('drawing IDs')
  if (same) return ids
  world.finding(check, 'an edit is missing names or hashes',
    'The names and hashes returned for a drawing do not match what the agent added.',
    `added ${JSON.stringify(adds).slice(0, 500)}, got ${JSON.stringify(minted)}`)
  return []
}

export class Revisions {
  private readonly changes = new Map<string, Changes>()

  private keep(key: string, changes: Changes): void {
    this.changes.set(key, changes)
    if (this.changes.size > revisions_max) this.changes.delete(this.changes.keys().next().value!)
  }

  edit(world: Observer, board: string, asked: Json, answer: Json): void {
    // A very large request may have been beyond the observer's reading limit.
    if (typeof asked.request_id !== 'string') return
    const { result, sequence, base_sequence } = answer
    const adds = Array.isArray(asked.adds) ? asked.adds : []
    fields_check(world, 'edit drawing', { session: board, reverts: null }, answer)
    if (result === 'checked' || result === 'unchanged') {
      fields_check(world, 'edit drawing', { sequence: null, minted: [], hashes: {} }, answer)
      if (result === 'checked' ? asked.dry_run === true : adds.length === 0) return
    } else if (typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0) {
      if (result === 'replayed' && typeof base_sequence === 'number' && base_sequence > sequence) {
        if (adds.length > 0) named(world, adds, answer)
        return
      }
      if (result === 'written' && asked.dry_run !== true && base_sequence === sequence + 1) {
        const added = adds.length > 0 ? named(world, adds, answer) : []
        const removed = Array.isArray(asked.deletes) ? asked.deletes.filter(record)
          .flatMap(({ id }) => typeof id === 'string' ? [id] : []) : []
        this.keep(`${board} ${sequence}`, { added, removed })
        return
      }
    }
    world.finding(check, 'a wrong revision for an edit',
      'The revision returned for an edit does not fit the change.',
      `${board} ${asked.request_id} dry ${asked.dry_run} got ${JSON.stringify(answer)}`)
  }

  revert(world: Observer, board: string, asked: Json, answer: Json): void {
    const { sequence, seen } = asked
    if (typeof sequence !== 'number') return
    const next = typeof seen === 'number' ? seen + 1 : undefined
    fields_check(world, 'take back drawing', {
      session: board, result: 'written', reverts: sequence, sequence: next, minted: [],
      base_sequence: next === undefined ? undefined : next + 1,
    }, answer)
    const target = this.changes.get(`${board} ${sequence}`)
    if (target === undefined || typeof answer.sequence !== 'number') return
    this.keep(`${board} ${answer.sequence}`, { added: target.removed, removed: target.added })
  }

  // Read the actual page after each press. An Undo and Redo that both did nothing could otherwise
  // pass a round trip. A disjoint edit meanwhile must not be attributed to this press.
  page(world: Observer, board: string, sequence: number, records: ReadonlyMap<string, unknown>) {
    const expected = this.changes.get(`${board} ${sequence}`)
    if (expected === undefined) return
    const { added, removed } = expected
    if (added.length + removed.length === 0) return
    world.comparison('reverted records')
    const wrong = added.find((id) => !records.has(id)) ?? removed.find((id) => records.has(id))
    if (wrong === undefined) return
    world.finding(check, 'a revert leaves the wrong records',
      'After Undo or Redo the page has the wrong set of records.',
      `${board} at ${sequence}, ${wrong} is ${records.has(wrong) ? 'present' : 'absent'}`)
  }
}

const by_world = new WeakMap<World, Revisions>()
export function revisions(world: World): Revisions {
  const kept = by_world.get(world) ?? new Revisions()
  by_world.set(world, kept)
  return kept
}

export const revision_rules: readonly Rule[] = ['edit', 'revert'].map((action) => ({
  path: `/api/whiteboard/native/${action}`,
  receipt: (world, { json, url }, answer) => {
    const board = url.searchParams.get('session')
    if (board === null) return
    if (action === 'edit') revisions(world).edit(world, board, json, answer)
    else revisions(world).revert(world, board, json, answer)
  },
}))
