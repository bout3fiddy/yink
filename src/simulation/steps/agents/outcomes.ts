// The Workflows guide promises the result and an excerpt of the board's answer. Compare the
// two independently fetched views. Either can be older while work is still in progress, and
// the chat may already have retired the request. Only compare two terminal observations.

import type { Observer } from '../requests/receipts'
import type { Run } from './flows'
import type { Item } from './life'

type Request = Pick<Item, 'state' | 'stopped' | 'reply' | 'steps' | 'request_id' | 'workflow'>
type Result = Pick<Run, 'id' | 'phase' | 'request_id' | 'workflow' | 'outcome'>

export function result_check(world: Observer, run: Result, item: Request | undefined): void {
  if (run.phase !== 'ended' || !item || !item.request_id || run.request_id !== item.request_id ||
      (item.state !== 'updated' && item.state !== 'failed')) return
  const expected = item.state === 'updated' ? 'done' : item.stopped ? 'stopped' : 'failed'
  const output = [...(item.reply ?? '')].slice(0, 1000).join('')
  const steps = (item.steps ?? []).slice(-12)
  const { outcome } = run
  const wrong = (field: string) => world.finding('a workflow reports its request',
    `workflow: inconsistent ${field}`,
    `The workflow and its finished board request disagree on the ${field}.`,
    `Run ${run.id}, request ${item.request_id}, expected ${expected}.`)
  world.comparison('workflow and chat')
  if (item.workflow?.id !== run.workflow) wrong('workflow')
  if (outcome?.outcome !== expected) wrong('outcome')
  if (outcome?.output !== output) wrong('answer excerpt')
  if (!Bun.deepEquals(outcome?.steps, steps)) wrong('last steps')
}
