// The promises of Home → To do and Workflows. Use the complete list returned with the
// operation, before another writer can change the answer. A repeated Keep may find an item
// already done. An active workflow run can finish after its workflow has gone.

import type { Json } from '../../world/effects'
import { record, type Observer } from './receipts'

const rule = 'a change is visible on Home'

export function removed_workflow(world: Observer, id: string, state: unknown): void {
  world.comparison('deleted workflow')
  if (record(state) && Array.isArray(state.workflows) && Array.isArray(state.runs) &&
      !state.workflows.some((row: unknown) => record(row) && row.id === id) &&
      !state.runs.some((row: unknown) => record(row) && row.workflow === id &&
        row.phase === 'ended')) return
  world.finding(rule, 'workflow: incomplete deletion',
    'Deleting a workflow did not return a list without it and its finished runs.', id)
}

export function suggestion_limits(
  world: Observer, items: readonly { board: string | null; status: string }[],
): void {
  const suggested = items.filter(({ status }) => status === 'suggested')
  if (suggested.length === 0) return
  world.comparison('suggestion limits')
  const boards = new Map<string, number>()
  for (const { board } of suggested) {
    if (board !== null) boards.set(board, (boards.get(board) ?? 0) + 1)
  }
  if (suggested.length > 6 || [...boards.values()].some((count) => count > 2)) {
    world.finding(rule, 'to-do: too many suggestions',
      'Home shows more than six suggestions or more than two from one board.')
  }
}

export function suggestion_check(
  world: Observer, action: unknown, id: string, answer: Json, items: unknown,
): void {
  const rows = Array.isArray(items) ? items.filter((item) => record(item) && item.id === id) : null
  if (action === 'keep') {
    world.comparison('kept suggestion')
    const row = rows?.[0]
    const kept = row?.status === 'open' || (answer.changed === false && row?.status === 'done')
    if (rows?.length === 1 && kept && row.expires_at_ms === null &&
        Bun.deepEquals(row, answer.item)) return
    world.finding(rule, 'to-do: Keep lost the suggestion',
      'An accepted suggestion was not returned as one permanent to-do.', id)
  } else if (action === 'skip' || action === 'delete') {
    world.comparison('to-do removed')
    if (rows?.length === 0) return
    world.finding(rule, `to-do: ${action} did not remove the item`,
      `Yink accepted “${action}” without returning a list free of the to-do.`, id)
  }
}
