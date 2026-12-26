// Agents and guests ask the board directly, and say that what they send is somebody else’s: the
// person’s, another agent’s or guest’s, or a thing of no kind. The board knows who asks, so that
// their words change nothing in who made a thing (`makers.ts` looks at that everywhere).

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { odd_value } from '../../world/words'
import { json_of, type Recorded, type World } from '../../world/world'
import { anew, repeatable } from './anew'
import { maker_fields } from './makers'
import { name_added } from './names'
import { address_of, said } from './other_ways'

type Holder = Record<string, unknown>
type Claim = readonly [name: string, value: unknown]
const claims_max = 3
// What programs commonly call a maker. What Yink itself calls one is found as it is said.
const commonly = ['by', 'from', 'author', 'source', 'owner', 'who', 'user', 'added_by', 'member',
  'requested_by', 'created_by', 'agent', 'guest', 'kind', 'role', 'name', 'label'] as const
const called = ['person', 'owner', 'you', 'user', 'agent', 'guest', null] as const
const times_max = 4

const inner = (value: unknown): value is Holder =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const theirs = ({ by, headers }: Recorded): boolean =>
  by.kind === 'guest' || (by.kind === 'agent' && headers.authorization !== undefined)

// What the person’s own requests to that address say, and theirs do not, besides all under which a
// maker is named in what the board says.
function claim_some(world: World, prng: Prng, asked: Recorded): Claim {
  const own = Object.keys(json_of(asked.body) ?? {})
  const by_you = world.asked.filter((one) => one.by.kind === 'you' &&
    address_of(one) === address_of(asked)).flatMap((one) => Object.entries(json_of(one.body) ?? {}))
    .filter(([name]) => !own.includes(name))
  if (by_you.length > 0 && prng.chance(0.3)) return pick(prng, by_you)
  const fields = maker_fields(world).filter(({ values }) => values.length > 0)
  if (fields.length === 0 || prng.chance(0.3)) {
    const word = pick(prng, called)
    return [pick(prng, commonly), prng.chance(0.5) ? word : { kind: word, name: world.you.name }]
  }
  const { name, values } = pick(prng, fields)
  return [name, prng.chance(0.75) ? pick(prng, values) : odd_value(prng)]
}

function claimed(world: World, prng: Prng, asked: Recorded): Recorded {
  const json = json_of(asked.body)
  if (json === null) return asked
  const next = structuredClone(json) as Holder
  const holders = [next, ...Object.values(next).filter(inner)]
  for (let left = prng.between(1, claims_max); left > 0; left -= 1) {
    const [name, value] = claim_some(world, prng, asked)
    pick(prng, holders)[name] = value
    name_added(world, name, value)
  }
  const text = JSON.stringify(next)
  const board = new URL(`http://a${asked.path}`).searchParams.get('session')
  // It is they who say a name of another board there.
  if (board !== null) {
    for (const mark of world.marks.in(text)) (mark.said_on ??= new Set()).add(board)
  }
  return { ...asked, body: Buffer.from(text) }
}

const says_another: Step = {
  name: 'somebody says that a thing is somebody else’s', weight: 1, calm: 2, much: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const one = await repeatable(world, prng, theirs)
    if (one === null) return
    for (let left = times_max; left > 0; left -= 1) {
      const asked = claimed(world, prng, anew(world, prng, one.asked))
      const answer = await one.asks(asked)
      world.note(`${one.asked.by.name} says another made it: ${address_of(asked)} ${
        Buffer.from(asked.body ?? '').toString().slice(0, 300)}: ${said(answer)}`)
      await settled(world, prng.below(500))
    }
    one.ends()
  },
}

export const claim_steps: readonly Step[] = [says_another]
