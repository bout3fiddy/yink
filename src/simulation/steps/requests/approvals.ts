// The draft the person saw, the decision the board acknowledged, and what the agent received.
// Matching a retry to the same decision and receipt follows formal/Approvals.tla.

import type { GuestDraftView } from '../../../shared/multiplayer'
import type { Json } from '../../world/effects'
import type { World } from '../../world/world'
import { record, type Observer } from './receipts'
import type { Rule } from './watch'

export type Draft = Pick<GuestDraftView,
  'id' | 'bundle_hash' | 'state' | 'agent' | 'guest_name' | 'shape_ids' | 'text'>
type Accepted = {
  board: string; event: string; request_id: string; text: string
  guest: string; ids: readonly string[]; shown: string
  asked: Json; server: object; retried: boolean
}
type Receipt = { event: string; request_id: string; bundle: unknown; edit: string | null }
const check = 'what you approved is what runs'

export class Approvals {
  private readonly drafts = new Map<string, Draft>()
  private readonly decisions = new Map<string, Receipt>()
  readonly accepted = new Map<string, Accepted>()

  saw(board: string, draft: Draft): void {
    this.drafts.set(`${board} ${draft.id} ${draft.bundle_hash}`, draft)
  }

  // Observe the server even when the network then loses its reply.
  decided(world: Observer, board: string, asked: Json, answer: Json, server: object): void {
    if (asked.action !== 'accept' || typeof asked.draft_id !== 'string') return
    const { event_id: event, request_id } = answer
    const key = `${board} ${asked.draft_id}`
    if (answer.status !== 'accepted' || typeof event !== 'string' || !event ||
        typeof request_id !== 'string' || !request_id) {
      world.finding(check, 'a suggestion without a receipt',
        'The board accepted a suggestion without saying which request it became.', key)
      return
    }
    const edit = typeof asked.edited_text === 'string' ? asked.edited_text.trim() : null
    const bundle = asked.bundle_hash
    const decision = { event, request_id, bundle, edit }
    const prior = this.decisions.get(key)
    if (prior !== undefined) {
      world.comparison('approval retry')
      if (!Bun.deepEquals(prior, decision)) {
        world.finding(check, 'another decision for the same suggestion',
          'Two accepts of one suggestion disagree on the edit or the request.',
          `${key} was ${JSON.stringify(prior)}, now ${JSON.stringify(decision)}`)
      }
      return
    }
    this.decisions.set(key, decision)
    const draft = this.drafts.get(`${key} ${bundle}`)
    if (draft === undefined) return
    const to = draft.agent ? `@${draft.agent} ` : ''
    this.accepted.set(key, {
      board, event, request_id, text: to + (edit ?? draft.text.trim()),
      guest: draft.guest_name, ids: draft.shape_ids, shown: JSON.stringify(draft),
      asked, server, retried: false,
    })
  }
}

const by_world = new WeakMap<World, Approvals>()
export function approvals(world: World): Approvals {
  const known = by_world.get(world) ?? new Approvals()
  by_world.set(world, known)
  return known
}

export const approval_rules: readonly Rule[] = [{
  path: '/api/multiplayer/draft/decide',
  receipt: (world, { url, json, server }, answer) => {
    const board = url.searchParams.get('session')
    if (board !== null) approvals(world).decided(world, board, json, answer, server)
  },
}]

// A tablet can miss the response to Accept and retry after the computer starts up again.
// Only retry a request that the new server still lists. Older requests can be retired.
export async function retry_after_restart(world: World, accepted: Accepted): Promise<void> {
  const { board, server, asked, event, request_id } = accepted
  if (accepted.retried || server === world.server || !world.serving() || world.release_older())
    return
  accepted.retried = true
  const path = `/api/multiplayer/draft/decide?session=${board}`
  const answer = await world.stage.ask(path, { json: asked })
  if (answer.status === 0 || answer.status >= 500) return
  world.comparison('approval after restart')
  if (answer.ok && answer.json?.event_id === event && answer.json.request_id === request_id) return
  world.finding(check, 'an approval receipt changed on restart',
    'After a restart the same approval did not give back the original request.',
    `${event} on ${board} request ${request_id}, got ${answer.status} ${answer.text.slice(0, 500)}`)
}

export function approved_words(
  world: Observer, accepted: Accepted, item: Json, where: 'chat' | 'agent',
): void {
  const { event, request_id, board, text, guest, ids } = accepted
  world.comparison(where === 'chat' ? 'guest approval' : 'approved handoff')
  if (item.text !== text || item.request_id !== request_id || item.guest_name !== guest) {
    world.finding(check, `a different suggestion in ${where}`,
      `The ${where} got a different request than the person approved.`,
      `${event} on ${board} accepted ${JSON.stringify({ request_id, text, guest })}, ` +
      `got ${JSON.stringify([item.request_id, item.text, item.guest_name])}`)
  }
  if (where !== 'agent') return
  const sent = Array.isArray(item.selected_shapes)
    ? item.selected_shapes.map((one) => record(one) ? one.id : null) : []
  if (Bun.deepEquals(sent, ids)) return
  world.finding(check, 'a different selection for a suggestion',
    'The agent got a different selection from the one approved.',
    `${event} on ${board} approved ${JSON.stringify(ids)}, got ${JSON.stringify(sent)}`)
}
