// A request that was made in the run, made once more as a new one: with new words, and under a name
// of its own, as whoever asks gives one to each thing they ask, to be known by when it comes twice.

import '../../agents/commands'
import { uuid_v7 } from '../../agents/commands_canvas'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { json_of, type Recorded, type World } from '../../world/world'
import { is_own, names_in } from './names'
import { address_of, asker, renewed, said, type Answered, type Asker } from './other_ways'

const tries_max = 6

// Another name of the same form.
function name_like(prng: Prng, name: string, now_ms: number): string {
  if (/^[0-9a-f]{8}-/.test(name)) return uuid_v7(prng, now_ms)
  return name.replace(/[0-9a-f]/g, () => prng.below(16).toString(16))
}

// `keeps` says which names stay, as they are those of other things.
export function anew(
  world: World, prng: Prng, asked: Recorded, keeps: (name: string) => boolean = () => false,
): Recorded {
  const next = renewed(world, asked)
  const json = json_of(next.body)
  if (json === null) return next
  for (const { holder, name } of names_in(json)) {
    const was = holder[name] as string
    if (is_own(world, was) && !keeps(was)) holder[name] = name_like(prng, was, world.mac.date_ms())
  }
  return { ...next, body: Buffer.from(JSON.stringify(json, (_, value: unknown) =>
    typeof value === 'string' && recorded.test(value) ? sound_like(prng, value) : value)) }
}

// Nobody records the same sound twice. A picture may be the same, and is wrong when it is changed.
const recorded = /^(?!iVBOR|\/9j\/)[\w+/]{60,}={0,2}$/
function sound_like(prng: Prng, sound: string): string {
  const bytes = Buffer.from(sound, 'base64')
  for (let at = 1; at <= 8; at += 1) bytes[bytes.length - at] = prng.below(256)
  return bytes.toString('base64')
}

export const granted = ({ status }: Answered): boolean => status >= 200 && status < 300

// How a kind of request was refused when it was sent anew: it is seldom tried once more.
const refused_of = new WeakMap<World, Set<string>>()
const refused_again_chance = 0.1

// One that is taken again when it is sent anew. Null when none of a few is.
export async function repeatable(
  world: World, prng: Prng, fits: (asked: Recorded) => boolean = () => true,
): Promise<Asker & { asked: Recorded } | null> {
  const refused = refused_of.get(world) ?? new Set<string>()
  refused_of.set(world, refused)
  const some = refused_again_chance > prng.fraction()
  const all = world.asked.filter((one) => one.method === 'POST' && !/delete/.test(one.path) &&
    (some || !refused.has(one.path)) && fits(one))
  for (let count = 0; count < tries_max && all.length > 0; count += 1) {
    const address = pick(prng, [...new Set(all.map(address_of))])
    const asked = pick(prng, all.filter((one) => address_of(one) === address))
    const by = asker(world, prng, asked)
    if (by === null) continue
    const answer = await by.asks(anew(world, prng, asked))
    if (granted(answer)) return { asked, ...by }
    refused.add(asked.path)
    world.note(`${address} is not taken anew: ${said(answer)}`)
    by.ends()
  }
  return null
}
