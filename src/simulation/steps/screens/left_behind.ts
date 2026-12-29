import type { Page } from '../../screen/page'
import type { World } from '../../world/world'

export type Held = ReadonlyMap<string, number>

type Heard = { __heard(): [type: string, count: number][] }

export function held_by(world: World, page: Page): Held {
  const { window, timers } = page
  const all = new Map<string, number>([
    ['timers that repeat', timers.repeating()],
    ['live connections', world.network.sockets_open(page.program)],
  ])
  const whole: [string, unknown][] = [['window', window], ['document', window.document],
    ['body', window.document.body], ['screen’s part', window.visualViewport]]
  for (const [whose, target] of whole) {
    if (target === null || target === undefined) continue
    for (const [type, count] of (target as Heard).__heard()) {
      const name = `listeners to ${type} on the ${whose}`
      all.set(name, (all.get(name) ?? 0) + count)
    }
  }
  return all
}

export const held_more = (was: Held, is: Held): string[] =>
  [...is].filter(([name, count]) => count > (was.get(name) ?? 0)).map(([name]) => name)
