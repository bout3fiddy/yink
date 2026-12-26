// Other computers ask the server of names for a name and an address of their own, as Yink does when
// it is first installed: several from one home, the same again, and with something in it changed.
// Each is given its own, always the same, and nobody that of another.

import { pick } from '../../outside/chance'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { json_of, type Recorded, type World } from '../../world/world'
import { zone } from '../../yink/cloud'
import { body_altered } from './altered'

type Named = { readonly name: string; readonly secret: string; address: string | null }
type Said = { readonly status: number; readonly json: Record<string, unknown> }
const given = new WeakMap<World, Named[]>()

const at_once_max = 4
// More than a home has computers, so that some are told to come back later.
const claims_most = 24

async function asks(program: Program, path: string, body: Uint8Array): Promise<Said | null> {
  try {
    const asked = { method: 'POST', body: body as BodyInit }
    const answer = await program.fetch(`https://names.${zone}${path}`, asked)
    const json = json_of(new Uint8Array(await answer.arrayBuffer())) ?? {}
    return { status: answer.status, json }
  } catch {
    return null
  }
}

const bytes = (json: unknown) => new TextEncoder().encode(JSON.stringify(json))

const plain = (body: Uint8Array, { name, secret }: Named) =>
  Buffer.compare(body, bytes({ name, secret })) === 0

function named(world: World, all: Named[], { status, json: { name, secret } }: Said): void {
  if (status !== 200) return
  if (typeof name !== 'string' || typeof secret !== 'string' ||
    all.some((one) => one.name === name || one.secret === secret)) {
    world.finding('nobody sees what is not theirs', 'a name is given to two computers',
      'The server of names gave a computer no name, or that of another.', String(name))
    return
  }
  all.push({ name, secret, address: null })
}

// Whoever asks with a name and its secret is told its address, and nobody else is told any.
function address_told(world: World, all: readonly Named[], body: Uint8Array, said: Said): void {
  const asked = json_of(body) ?? {}
  const whose = all.find(({ name, secret }) => name === asked.name && secret === asked.secret)
  const { status, json: { door } } = said
  if (whose === undefined) {
    if (status !== 200 && door === undefined) return
    world.finding('nobody sees what is not theirs', 'an address is told without its secret',
      'The server of names told an address to somebody who does not have its secret.',
      `${Buffer.from(body)}: ${status} ${String(door)}`)
    return
  }
  // What is changed besides the two may be refused.
  if (status >= 400 && status < 500 && !plain(body, whose)) return
  const other = all.some((one) => one !== whose && one.address === door)
  if (status === 200 && typeof door === 'string' && !other &&
    (whose.address ?? door) === door) {
    whose.address = door
    return
  }
  world.finding('what was saved stays saved', `a computer has not its own address: ${status}`,
    'The server of names tells a computer no address, that of another, or not the same again.',
    `${whose.name}: ${status} ${String(door)}, before ${whose.address}`)
}

async function claims(world: World, prng: Prng, program: Program, all: Named[]): Promise<void> {
  const count = prng.chance(0.2) ? prng.between(1, claims_most) : prng.between(1, 3)
  for (let left = count; left > 0;) {
    const some = Math.min(left, prng.between(1, at_once_max))
    const answers = await Promise.all(Array.from({ length: some }, () =>
      asks(program, '/claim', bytes({}))))
    for (const answer of answers) if (answer !== null) named(world, all, answer)
    const told = answers.filter((answer) => answer !== null).map(({ status }) => status)
    world.note(`other computers ask for a name: ${told.join(', ')}`)
    left -= some
  }
}

async function addresses(world: World, prng: Prng, program: Program, all: Named[]): Promise<void> {
  const { name, secret } = pick(prng, all)
  const asked: Recorded = {
    by: world.you, method: 'POST', path: '/door', headers: {}, body: bytes({ name, secret }),
  }
  // A name is no secret: it stands in every link. Somebody may try it with a secret of their own.
  const made_up = Array.from({ length: 64 }, () => prng.below(16).toString(16)).join('')
  const wrong = [made_up, ...all.map((one) => one.secret).filter((one) => one !== secret)]
  const altered = Array.from({ length: 2 }, () => body_altered(world, prng, asked)?.body ?? null)
  const theirs = bytes({ name, secret: pick(prng, wrong) })
  const bodies = [asked.body!, asked.body!, theirs, ...altered]
  await Promise.all(bodies.map(async (body) => {
    if (body === null) return
    await settled(world, prng.below(50))
    const said = await asks(program, '/door', body)
    if (said !== null) address_told(world, all, body, said)
  }))
}

const names_asked: Step = {
  name: 'other computers ask the server of names', weight: 0.4,
  run: async (world, prng) => {
    const { roads } = world
    if (roads === null) return
    const { program } = roads.stranger()
    if (program.gone) return
    const all = given.get(world) ?? []
    given.set(world, all)
    if (all.length === 0 || prng.chance(0.6)) await claims(world, prng, program, all)
    for (let left = prng.between(1, 3); left > 0 && all.length > 0; left -= 1) {
      await addresses(world, prng, program, all)
    }
  },
}

export const names_server_steps: readonly Step[] = [names_asked]
