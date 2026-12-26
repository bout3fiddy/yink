// Whether nothing went wrong around something while it was done: the board still runs, its computer
// is awake and well, its folders are where they were, and no agent fell over. What is wrong after
// such trouble comes of it, and the trouble is a finding of its own.

import type { World } from '../world/world'

export function untroubled(world: World): () => boolean {
  const { server, mac, slots } = world
  const { away_count } = slots
  const quiet = () => mac.trouble === null && mac.host.reach === 'up' && !slots.away &&
    !world.disturbed && !(mac.asleep_until_ms > world.clock.elapsed_ms())
  const before = quiet() && world.serving()
  const [slept_ms, count] = [mac.asleep_until_ms, mac.ended_count]
  const since = () => mac.ended_count === count ? [] : mac.ended.slice(count - mac.ended_count)
  const fell = () => since().some(({ program, ending }) =>
    ending.code === 1 && program.options.argv.includes('agent-host'))
  return () => before && quiet() && world.server === server && world.serving() &&
    mac.asleep_until_ms === slept_ms && slots.away_count === away_count && !fell()
}
