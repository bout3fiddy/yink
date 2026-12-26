// The same is done many times over, faster than anybody sees to it: until there are as many as
// Yink keeps, or more. What it takes no more of it says so, and nothing that was there goes for it.

import '../../agents/commands'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import type { Mark } from '../../world/marks'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { View } from '../../world/views'
import type { Recorded, World } from '../../world/world'
import { limits } from './altered'
import { anew, repeatable } from './anew'
import { address_of, said, type Asks } from './other_ways'

// More than most lists hold. The longest are only filled now and then.
const many_min = 8
const many_max = 150
const most_max = 600
const together_max = 8
// Under the rate at which a program that goes on by itself is noticed (`world/rates.ts`).
const each_ms = 1500
const open_states = ['queued', 'received', 'working']

type Listed = Record<string, unknown>
const list = (value: unknown): Listed[] => Array.isArray(value) ? value as Listed[] : []

// What stays until somebody takes it away, however much comes after it. Of what is over, such as
// answered requests and to-dos that are done, the oldest go.
const lasting: Readonly<Record<string, (json: Listed) => Listed[]>> = {
  '/api/todos': ({ items }) => list(items).filter(({ status }) => status === 'open'),
  '/api/workflows': ({ workflows }) => list(workflows),
  '/api/sessions': ({ sessions, projects }) =>
    [...list(projects), ...list(sessions).map(({ id, name }) => ({ id, name }))],
  '/api/whiteboard/chat': ({ items }) =>
    list(items).filter(({ state }) => open_states.includes(String(state))),
  '/api/multiplayer/chat': ({ drafts }) =>
    list(drafts).filter(({ state }) => state === 'pending'),
}

type Of = { readonly address: string; readonly names: readonly string[] }

// But for what the request itself is about, which it may change.
function marks_lasting(world: World, view: View, { path, body }: Recorded): Map<Mark, Of> {
  const about = `${path} ${Buffer.from(body ?? '').toString('latin1')}`
  const found = new Map<Mark, Of>()
  for (const [address, value] of view) {
    const kept = lasting[address.replace(/\?.*/, '')]?.(value as Listed) ?? []
    for (const { id, key, ...more } of kept) {
      const names = [id, key].filter((name): name is string => typeof name === 'string')
      if (names.some((name) => about.includes(name))) continue
      for (const mark of world.marks.in(JSON.stringify(more))) found.set(mark, { address, names })
    }
  }
  return found
}

async function sent(world: World, prng: Prng, asks: Asks, asked: Recorded, count: number) {
  const all = new Map<string, number>()
  for (let left = count; left > 0;) {
    const some = Math.min(left, prng.between(1, together_max))
    const answers = await Promise.all(Array.from({ length: some }, () =>
      asks(anew(world, prng, asked))))
    for (const answer of answers.map(said)) all.set(answer, (all.get(answer) ?? 0) + 1)
    left -= some
    await settled(world, some * each_ms)
  }
  return all
}

const many_times: Step = {
  name: 'the same is done many times over', weight: 0.6, calm: true, much: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const one = await repeatable(world, prng)
    if (one === null) return
    const most = prng.chance(0.15) ? most_max : many_max
    const some = limits.filter((limit) => limit >= many_min && limit <= most)
    const count = pick(prng, some) + prng.between(1, 4)
    const { calm } = world
    const before = calm ? marks_lasting(world, await told(world), one.asked) : null
    const { server } = world
    const answers = await sent(world, prng, one.asks, one.asked, count)
    one.ends()
    const what = address_of(one.asked)
    world.note(`${count} times ${what}: ${[...answers].map((some) => some.join(' ')).join(', ')}`)
    if (before === null || world.server !== server) return
    await settled(world, 1000)
    const now = await told(world)
    const there = new Set(world.marks.in(JSON.stringify([...now])))
    // An agent may have taken something away meanwhile, or changed it, and named it for that.
    const writes = (world.writes ?? []).join('\n')
    const gone = [...before].filter(([mark, { address, names }]) => now.has(address) &&
      !there.has(mark) && !names.some((name) => writes.includes(name)))
    if (gone.length === 0) return
    world.finding('what was saved stays saved', `gone when there are many: ${what}`,
      'Something that was there went as more came, and nobody took it away.',
      `after ${count} of ${what}, ${[...answers].join('; ')}\n${
        Buffer.from(one.asked.body ?? '').toString().slice(0, 300)}\n${
        gone.map(([mark, { address }]) => `${mark.word}, ${mark.kind}, in ${address}`).join('\n')}`)
  },
}

export const many_steps: readonly Step[] = [many_times]
