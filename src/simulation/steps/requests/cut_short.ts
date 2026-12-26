// The board ends at any moment of a request, and begins again. What was asked is then wholly done
// or not at all, and is done where the answer said so. Asked again, it is done once.

import { pick, shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { granted } from './anew'
import {
  alike, asks, deep_max, differ, held, in_the_middle, open_count, rests, work_begins,
  work_over,
} from './between'
import { left_of, seen_now, type Seen } from './left'
import { names_itself } from './names'
import { said, type Answered } from './other_ways'
import { sent_once, started_again } from './sent_again'
import { pairs_of, ready, type Pair, type Ready } from './things'

const rule = 'what the board was asked as it ended is done or not'
const kinds_max = 4
const after_answer = 2
// Kept in memory only, as `gone_with_program` says: guests and all about them.
const in_memory = /^\/api\/(multiplayer\/chat|latest|sessions)\b/

type Cut = { readonly kind: string; readonly pair: Pair; readonly deep: number
  readonly how: 'SIGTERM' | 'SIGKILL'; readonly at: number; readonly gap_ms: number }
type Left = { readonly none: string[]; readonly alone: string[]; readonly now: string[]
  readonly answer: Answered; readonly cut: Ready }

const left_in = (seen: Seen, { words }: Ready): string[] =>
  left_of(seen, words).filter((line) => !in_memory.test(line))

// One that is not asked, one that is, and one at a moment of which the board ends.
async function cut_short(
  world: World, prng: Prng, { pair, deep, how, at, gap_ms }: Cut,
): Promise<Left | null> {
  const open = await open_count(world)
  const none = await ready(world, prng, pair, deep)
  const alone = await ready(world, prng, pair, deep)
  const cut = await ready(world, prng, pair, deep)
  if (typeof none === 'string' || typeof alone === 'string' || typeof cut === 'string') return null
  if (!granted(await asks(world, prng, alone.a))) return null
  // What an agent has in hand ends in one way or another, whenever the board does.
  if (await open_count(world) > open) return null
  const asked = await rests(world)
  if (asked === null) return null
  const before = left_in(seen_now(world, asked), alone)
  const one = await held(world, prng, cut.a, gap_ms)
  if (one === null) return null
  const { server } = world
  const { answer } = await in_the_middle(world, one, at, () => server?.signal(how))
  await started_again(world, how)
  const view = await rests(world)
  if (view === null) return null
  const seen = seen_now(world, view)
  const [now, still] = [left_in(seen, cut), left_in(seen, alone)]
  // Of some things there is only one, and whoever asked last has it.
  const taken_over = differ(before, still).filter((line) => now.includes(line))
  return { none: left_in(seen, none), alone: [...still, ...taken_over].sort(), now, answer, cut }
}

const is_right = ({ now, alone, none, answer }: Left): boolean =>
  alike(now, alone) || (!granted(answer) && alike(now, none))

function told_half(world: World, { kind, how, at }: Cut, left: Left, words: string): void {
  const { now, alone, none, answer, cut } = left
  const less = differ(alone, now), more = differ(now, alone)
  const place = [...less, ...more][0]?.replace(/: .*/s, '') ?? ''
  world.finding(rule, `cut short, ${words}: ${kind}: ${place}`,
    `The board ended (${how}) while it was asked ${kind}, and then it was ${words}.`,
    [`after ${at} jobs, answered ${said(answer)}`, `${cut.a.path} ${
      Buffer.from(cut.a.body ?? '').toString('utf8', 0, 400)}`,
    `is not there: ${less.join('\n  ')}`, `is there as well: ${more.join('\n  ')}`,
    `not asked:\n  ${none.join('\n  ')}`, `asked:\n  ${alone.join('\n  ')}`,
    `cut short:\n  ${now.join('\n  ')}`].join('\n').slice(0, 9000))
}

// It comes again under its own name, from whoever heard no answer.
async function asked_again(world: World, prng: Prng, test: Cut, left: Left): Promise<void> {
  const { a, words } = left.cut
  if (granted(left.answer) || !names_itself(world, a.body) || sent_once.test(a.path)) return
  const answer = await asks(world, prng, a)
  // Whoever has no right to it any more, now that the board has ended, does not ask again.
  if ([401, 403, 404, 0].includes(answer.status)) return
  const view = await rests(world)
  if (view === null) return
  const now = left_in(seen_now(world, view), { ...left.cut, words })
  if (granted(answer) && alike(now, left.alone)) return
  // Work that was asked for later may have got less far, or an agent has answered otherwise.
  if (granted(answer) && !alike(left.now, left.none) && !alike(left.now, left.alone)) return
  told_half(world, test, { ...left, now, answer },
    granted(answer) ? 'asked again and not done once' : 'asked again and refused')
}

async function kind_cut(world: World, prng: Prng, kind: string, pair: Pair): Promise<boolean> {
  for (const deep of [0, deep_max]) {
    const first = await ready(world, prng, pair, deep)
    const one = typeof first === 'string' ? null : await held(world, prng, first.a, 0)
    if (one === null) continue
    const { answer, jobs } = await in_the_middle(world, one, Infinity, () => {})
    await settled(world)
    if (!granted(answer)) continue
    const how = pick(prng, ['SIGTERM', 'SIGKILL'] as const)
    const test = { kind, pair, deep, how, at: prng.between(1, jobs + after_answer),
      gap_ms: pick(prng, [0, 1, 20]) }
    if (work_over(world)) return true
    const left = await cut_short(world, prng, test)
    if (left === null) return true
    world.note(`cut short: ${kind}: ${how} after ${test.at} of ${jobs} jobs: ${
      said(left.answer)}, ${is_right(left) ? 'right' : 'half'}`)
    if (is_right(left)) await asked_again(world, prng, test, left)
    else {
      // Once more: what is not the same each time says nothing.
      if (work_over(world)) return true
      const again = await cut_short(world, prng, test)
      if (again === null || is_right(again) || !alike(again.alone, left.alone) ||
        !alike(again.now, left.now)) return true
      told_half(world, test, left, granted(left.answer) ? 'lost' : 'half done')
    }
    return true
  }
  return false
}

const cut_step: Step = {
  name: 'the board ends in the middle of a request', weight: 0.3, calm: 1.5, much: true,
  run: async (world, prng) => {
    if (!world.serving() || !world.calm) return
    work_begins(world)
    const kinds = new Map<string, Pair>()
    for (const [name, all] of pairs_of(world)) {
      const pair = pick(prng, all)
      if (pair.thing !== null) kinds.set(name.split(' | ')[0]!, pair)
    }
    for (const [kind, pair] of shuffled(prng, [...kinds]).slice(0, kinds_max)) {
      if (await kind_cut(world, prng, kind, pair) || work_over(world)) return
    }
  },
}

export const cut_short_steps: readonly Step[] = [cut_step]
