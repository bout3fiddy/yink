// When the file of a picture was not there, and who removed it, by Yink's own source. The board
// takes no change to a shape while the file of the picture it shows is missing, and a picture that
// is missing is told of with this.

import type { World } from '../../world/world'

type Gone = { readonly from_ms: number; until_ms: number; readonly words: string }
const gone_known = new WeakMap<World, Map<string, Gone[]>>()

export function dropped_begin(world: World): void {
  const all = new Map<string, Gone[]>()
  gone_known.set(world, all)
  const { files, power_cuts_ms } = world.mac
  files.on_name = (folder, name, there) => {
    if (folder.name !== 'pictures' || !/^[0-9a-f]{64}$/.test(name)) return
    const now_ms = world.clock.elapsed_ms()
    const gone = all.get(name) ?? []
    all.set(name, gone)
    if (there) {
      const last = gone.at(-1)
      if (last?.until_ms === Infinity) last.until_ms = now_ms
      return
    }
    const where = world.packs.command.where(new Error('removed').stack ?? '')
    const cut = power_cuts_ms.length > 0 ? ', after a power cut' : ''
    gone.push({ from_ms: now_ms, until_ms: Infinity,
      words: `Its file was removed at ${Math.round(now_ms)} ms${cut}, by:\n${where.join('\n')}` })
  }
}

const gone_of = (world: World, hash: string) => gone_known.get(world)?.get(hash) ?? []

export const dropped_words = (world: World, hash: string): string =>
  gone_of(world, hash).at(-1)?.words ?? 'Nobody removed its file.'

export const was_gone = (world: World, hash: string, at_ms: number): boolean =>
  gone_of(world, hash).some(({ from_ms, until_ms }) => from_ms <= at_ms && at_ms <= until_ms)
