// What the board refused of what the programs of agents told it of a request, and the requests on
// which they asked the person something: read as it goes by, since a program cannot always write it
// down when a disk fails.

import type { Sent } from '../outside/network'
import type { Program } from '../outside/program'
import { json_of, type World } from '../world/world'

const path_ack = '/api/whiteboard/ack'
const path_question = '/api/whiteboard/question'

type Acked = {
  readonly id: string
  readonly state: string
  readonly words: boolean
  readonly turn: string | null
}
type Refused = { readonly id: string; readonly state: string; readonly status: number }
const all = new WeakMap<World, Refused[]>()
const questions = new WeakMap<World, Set<string>>()
const words_told = new WeakMap<World, Set<string>>()
const words_own = new WeakMap<World, Map<string, Set<string>>>()
const along = new WeakMap<World, Set<string>>()

export const refused_of = (world: World, id: string): readonly Refused[] =>
  (all.get(world) ?? []).filter((one) => one.id === id)

// Whether an agent asked the person something about this request.
export const question_on = (world: World, id: string): boolean =>
  questions.get(world)?.has(id) ?? false

// Whether the board took what a listener heard of the recording of this request.
export const words_taken = (world: World, id: string): boolean =>
  words_told.get(world)?.has(id) ?? false

// What agents said by themselves that they heard in the recording of this request: anything.
export const words_of_agents = (world: World, id: string): ReadonlySet<string> =>
  words_own.get(world)?.get(id) ?? new Set()

// These tell the board by themselves what the person's program heard.
const hearers = /^yink (agent-host|whiteboard-listen)\b/

// Whether the board took this request as one of several of a turn that goes by another's number.
export const taken_along = (world: World, id: string): boolean =>
  along.get(world)?.has(id) ?? false

export function acks_install(world: World): void {
  const refused: Refused[] = []
  const asks = new Set<string>()
  all.set(world, refused)
  questions.set(world, asks)
  const told = new Set<string>()
  words_told.set(world, told)
  const own = new Map<string, Set<string>>()
  words_own.set(world, own)
  const others = new Set<string>()
  along.set(world, others)
  const { network } = world
  const { on_request, on_sent } = network
  const waiting = new Map<Sent, Promise<Acked | null>>()
  network.on_request = (from, request, about) => {
    on_request?.(from, request, about)
    const { pathname } = new URL(request.url)
    if (request.method !== 'POST' || ![path_ack, path_question].includes(pathname)) return
    const by_yink = hearers.test((from.owner as Partial<Program>).name ?? '')
    waiting.set(about, request.clone().arrayBuffer().then((body) => {
      const { event, state, heard, turn } = json_of(new Uint8Array(body)) ?? {}
      if (typeof event !== 'string') return null
      // Also one that is never answered may have been taken.
      if (typeof heard === 'string' && !by_yink) {
        own.set(event, (own.get(event) ?? new Set()).add(heard))
      }
      return { id: event, state: typeof state === 'string' ? state : 'asks',
        words: typeof heard === 'string',
        turn: (turn as { id?: string } | undefined)?.id ?? null }
    }, () => null))
  }
  network.on_sent = (to, about, bytes) => {
    on_sent?.(to, about, bytes)
    const asked = waiting.get(about)
    if (asked === undefined) return
    waiting.delete(about)
    const { status } = about
    void asked.then((one) => {
      if (one === null || status === null) return
      if (one.state === 'asks') return void (status < 400 && asks.add(one.id))
      if (status >= 400) return void refused.push({ id: one.id, state: one.state, status })
      if (one.words) told.add(one.id)
      if (one.turn !== null && one.turn !== one.id) others.add(one.id)
    })
  }
}
