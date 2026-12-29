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
