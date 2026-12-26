// What a Play obliges Yink to show later. The request names the workflow and key. The server
// chooses the run and request IDs once, even if the answer never reaches the device.
// A later complete read, including one on another server, must account for the receipt.

import type { Json } from '../../world/effects'
import type { World } from '../../world/world'
import { record, type Observer } from './receipts'

type Run = {
  id: string; workflow: string; cause: string; request_id: string; board: string
  phase: string; outcome: unknown
}
type PromiseOfRun = {
  readonly run: Run
  readonly server: object
  readonly at_ms: number
  readonly accepted: boolean
}

const key_of = (workflow: string, cause: string) => JSON.stringify([workflow, cause])
const promised = 'a workflow keeps its run'
const named = (value: unknown) => typeof value === 'string' && value !== ''
const identifies = (value: Json): value is Json & Run =>
  [value.id, value.request_id, value.board, value.workflow, value.cause].every(named)

// The limit in the guide. Older runs can have been displaced, even if a later deletion made
// room again. The ones still in the list must keep their identity in either case.
export const runs_max = 64
export class Plays {
  private readonly kept = new Map<string, PromiseOfRun>()

  private remember(key: string, one: PromiseOfRun): void {
    if (this.kept.size >= runs_max && !this.kept.has(key)) {
      this.kept.delete(this.kept.keys().next().value!)
    }
    this.kept.set(key, one)
  }

  accepted(
    world: Observer, workflow: string, key: string, value: unknown, server: object, at_ms: number,
  ): void {
    if (!record(value) || !identifies(value)) {
      world.finding(promised, 'workflow: incomplete Play receipt',
        'Yink accepted Play without identifying the run and its board request.')
      return
    }
    const cause = `play:${key}`
    // The receipt checker reports a reply for a different operation. Never use it as truth.
    if (value.workflow !== workflow || value.cause !== cause) return
    const name = key_of(workflow, cause)
    const was = this.kept.get(name)
    if (was) {
      world.comparison('Play retry')
      this.same(world, was.run, value)
      // Replies may arrive in the opposite order. Only a later read can check progress.
      if (was.accepted) return
    }
    this.remember(name, { run: value, server, at_ms, accepted: true })
  }

  private same(world: Observer, was: Run, now: Run): void {
    if (was.id !== now.id || was.request_id !== now.request_id || was.board !== now.board) {
      world.finding(promised, 'workflow: changed identity',
        'One workflow trigger points to two different runs or board requests.',
        `${was.id} / ${was.request_id} became ${now.id} / ${now.request_id}`)
    }
  }

  read(
    world: Observer, workflows: readonly { id: string }[], runs: readonly Run[],
    server: object, at_ms: number, crowded: boolean,
  ): void {
    const current = new Map<string, Run>()
    const requests = new Set<string>()
    for (const run of runs) {
      if (!record(run) || !identifies(run)) {
        world.finding(promised, 'workflow: incomplete run',
          'A workflow run does not identify its board request or what started it.')
        continue
      }
      if (requests.has(run.request_id)) {
        world.finding(promised, 'workflow: reused board request',
          'Two runs refer to the same board request.', run.request_id)
      }
      requests.add(run.request_id)
      current.set(key_of(run.workflow, run.cause), run)
    }
    for (const [key, { run, at_ms: when, server: from, accepted }] of this.kept) {
      if (when >= at_ms) continue
      const now = current.get(key)
      if (!now) {
        const exists = workflows.some((flow) => flow.id === run.workflow)
        if (accepted && exists && !crowded) {
          world.finding(promised, 'workflow: missing Play',
            'A retained workflow lost a run after acknowledging Play.', run.id)
        }
        this.kept.delete(key)
        continue
      }
      if (accepted) world.comparison(from === server ? 'Play read back' : 'Play after restart')
      this.same(world, run, now)
      if (run.phase === 'ended') {
        world.comparison('final workflow result')
        if (now.phase !== 'ended' || !Bun.deepEquals(run.outcome, now.outcome)) {
          world.finding(promised, 'workflow: changed final result',
            'The final result of a retained workflow run changed.', run.id)
        }
      }
    }
    for (const [key, run] of current) {
      const was = this.kept.get(key)
      if (was && was.at_ms >= at_ms) continue
      this.remember(key, { run, server, at_ms, accepted: was?.accepted ?? false })
    }
  }
}

const plays = new WeakMap<World, Plays>()
export function plays_of(world: World): Plays {
  let kept = plays.get(world)
  if (kept === undefined) plays.set(world, kept = new Plays())
  return kept
}
