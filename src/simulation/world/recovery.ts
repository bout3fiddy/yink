// Yink can give the same answer before and after a restart by never giving one. Decide what
// Home needs before looking at the answers. These are plain reads by the computer itself, with
// no board, cursor or long poll. A failure during an outage says nothing about recovery.

import type { Answer } from './browser'
import type { Json } from './effects'
import type { World } from './world'

type Seen = Pick<Answer, 'status' | 'ok' | 'json'>
type Observer = Pick<World, 'finding' | 'comparison' | 'not_simulated'>

const object = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const list = Array.isArray
const needs: Record<string, (body: Json) => boolean> = {
  features: ({ features }) => object(features) &&
    ['workflows', 'follow', 'todos'].every((name) => typeof features[name] === 'boolean'),
  sessions: ({ sessions, projects }) => list(sessions) && list(projects),
  settings: ({ prompt, agents }) => typeof prompt === 'string' && list(agents),
  latest: ({ agents, asks }) => list(agents) && list(asks),
  workflows: ({ workflows, runs }) => list(workflows) && list(runs),
  todos: ({ items }) => list(items),
  follow: ({ place, reads, drafts }) => object(place) && object(reads) && object(drafts),
}

export const needed = Object.keys(needs).map((name) => `/api/${name}`)
const switched = new Set(['workflows', 'todos', 'follow'])

// One sweep at a time, with more than a second of quiet between them, then a fresh server.
// Keep failure evidence within this recovery period. Unknown flags, no observation and a
// single interruption do not establish that a feature is broken.
export class Recovery {
  private readonly refused = new Map<string, number>()
  private readonly timed_out = new Set<string>()

  // The short timeout used to discover views is insufficient to judge a read. Give a
  // previously slow one the full wait used for known views on the next sweep.
  needs_time(path: string): boolean {
    return this.timed_out.has(path)
  }

  check(world: Observer, seen: ReadonlyMap<string, Seen | null>): void {
    const flags = seen.get('/api/features')
    const on = flags?.ok ? flags.json?.features : null
    for (const [name, valid] of Object.entries(needs)) {
      const path = `/api/${name}`
      const missing = `unverified read of ${path}`
      if (switched.has(name) && on?.[name] !== true) {
        this.refused.delete(path)
        this.timed_out.delete(path)
        if (on?.[name] !== false) world.not_simulated.add(missing)
        continue
      }
      const answer = seen.get(path)
      if (!answer) {
        // Null means the timer fired. No entry means there was no observation.
        if (answer === null && this.timed_out.has(path)) {
          world.not_simulated.delete(missing)
          world.comparison('Home reads')
          world.finding('the board comes back', `read times out: ${path}`,
            `Home got no answer from ${path}, even after a second, longer wait.`)
          continue
        }
        if (answer === null) this.timed_out.add(path)
        world.not_simulated.add(missing)
        continue
      }
      this.timed_out.delete(path)
      const { status, ok, json } = answer
      const first = this.refused.get(path)
      if (!ok && first === undefined) {
        this.refused.set(path, status)
        world.not_simulated.add(missing)
        continue
      }
      world.not_simulated.delete(missing)
      world.comparison('Home reads')
      if (ok) {
        this.refused.delete(path)
        if (object(json) && valid(json)) continue
        world.finding('the board comes back', `incomplete read: ${path}`,
          `Yink said it read ${path}, but Home did not get the data it needs.`,
          `Status ${status}, fields ${Object.keys(json ?? {}).join(', ')}`)
      } else {
        world.finding('the board comes back', `unavailable read: ${path}`,
          `Home still cannot read ${path} after the trouble ended.`,
          `The computer itself got ${first}, then ${status}.`)
      }
    }
  }
}
