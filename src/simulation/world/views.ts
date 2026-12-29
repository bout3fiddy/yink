import type { Answer, Browser } from './browser'
import { names_look } from './names'
import { whole_check } from './whole'
import type { Recorded, World } from './world'

export type View = ReadonlyMap<string, unknown>

const boards_max = 3
const answer_ms_max = 2000
const again_ms_max = 40_000
const parts = {
  multiplayer: ['me', 'chat', 'name'],
  whiteboard: ['chat', 'members', 'native/scene', 'ask', 'agent/models', 'take/now', 'question'],
}

const addresses_kept = new WeakMap<object, readonly string[]>()

export function addresses(world: World): readonly string[] {
  const { command } = world.packs
  const kept = addresses_kept.get(command) ?? addresses_found(command.text)
  addresses_kept.set(command, kept)
  return kept
}

function addresses_found(text: string): string[] {
  const found = new Set<string>()
  for (const [, address] of text.matchAll(/["'`](\/api\/[a-z0-9_./-]+)["'`]/g)) {
    if (!address!.endsWith('/')) found.add(address!)
  }
  for (const [under, names] of Object.entries(parts)) {
    for (const name of names) found.add(`/api/${under}/${name}`)
  }
  return [...found].sort()
}

type Learnt = {
  readonly closed: Set<string>
  readonly boardless: Set<string>
  readonly answers: Set<string>
}
const learnt_of = new WeakMap<World, Map<string, Learnt>>()
const nowhere = '?session=ffffffffffffffff'

function learnt(world: World): Learnt & { readonly first: boolean } {
  const releases = learnt_of.get(world) ?? new Map<string, Learnt>()
  learnt_of.set(world, releases)
  const known = releases.get(world.release())
  const all = known ??
    { closed: new Set<string>(), boardless: new Set<string>(), answers: new Set<string>() }
  releases.set(world.release(), all)
  return { ...all, first: known === undefined }
}

function looked_at(world: World, address: string, json: unknown): void {
  world.kinds.look(address, json)
  names_look(world, address, json)
  whole_check(world, 'The person', address.replace(/\?.*/, ''), json)
  world.on_view?.(address, json)
}

const unopened = '"pages":0,"page_names":[]'
export const said_of = ({ json, text }: Answer): unknown => !text.includes(unopened) ? json
  : JSON.parse(text.replaceAll(unopened, '"pages":1,"page_names":["Page 1"]'))

export async function views_read(world: World, browser: Browser): Promise<View> {
  const begun = { last: world.asked.at(-1), date_ms: world.mac.date_ms() }
  const { json } = await browser.ask('/api/sessions')
  const boards = ((json?.sessions ?? []) as { id: string }[]).slice(0, boards_max)
  const view = new Map<string, unknown>()
  const { closed, boardless, answers, first } = learnt(world)
  const read = async (address: string) => {
    const patience_ms = answers.has(address) ? again_ms_max : answer_ms_max
    const late = new Promise<null>((done) => void world.clock.after(patience_ms, null,
      () => done(null)))
    const answer = await Promise.race([browser.ask(address), late])
    if (answer?.ok) answers.add(address)
    return answer
  }
  for (const address of addresses(world)) {
    if (closed.has(address)) continue
    const plain = await read(address)
    if (plain?.status === 405) closed.add(address)
    if (plain?.ok && plain.json !== null) {
      view.set(address, said_of(plain))
      looked_at(world, address, plain.json)
      if (first && (await read(address + nowhere))?.text === plain.text) boardless.add(address)
    }
    if (plain === null || plain.status === 405 || plain.status === 404) continue
    if (boardless.has(address)) continue
    for (const { id } of boards) {
      const board = `?session=${id}`
      const answer = await read(address + board)
      if (answer?.ok && answer.json !== null) {
        view.set(address + board, said_of(answer))
        looked_at(world, address, answer.json)
      }
      if (answer === null || answer.status === 405 || answer.status === 404) break
    }
  }
  begun_of.set(view, begun)
  return view
}

type Begun = { readonly last: Recorded | undefined; readonly date_ms: number }
const begun_of = new WeakMap<View, Begun>()

export function view_of(from: View, all: Iterable<readonly [string, unknown]>): View {
  const view = new Map(all)
  const begun = begun_of.get(from)
  if (begun !== undefined) begun_of.set(view, begun)
  return view
}

const by_day = / days( \d+)+$/
const day_of = (date_ms: number) => new Date(date_ms).toDateString()
const said_chars_min = 4
const event_path = '/api/whiteboard/event'
const told_of_events = ['/api/whiteboard/chat', '/api/latest', '/api/sessions'] as const

export function meanwhile(world: World, was: View): (at: string, now: unknown) => boolean {
  const begun = begun_of.get(was)
  if (begun === undefined) return () => false
  const { asked: all } = world
  const asked = all.slice(begun.last === undefined ? 0 : all.indexOf(begun.last) + 1)
    .filter(({ method }) => method !== 'GET')
  const paths = new Set(asked.map(({ path }) => path.replace(/\?.*/, '')).flatMap((path) =>
    path.startsWith(event_path) ? [path, ...told_of_events] : [path]))
  const said = asked.map(({ body }) => Buffer.from(body ?? '').toString()).join('\n')
  const another_day = day_of(begun.date_ms) !== day_of(world.mac.date_ms())
  return (at, now) => paths.has(at.replace(/[ ?].*/s, '')) || (another_day && by_day.test(at)) ||
    (typeof now === 'string' && now.length >= said_chars_min && said.includes(now))
}

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const date_ms_min = 1e12
const moment_ms = 2

export function alike(was: unknown, is: unknown): boolean {
  if (Object.is(was, is)) return true
  if (typeof was === 'number' && typeof is === 'number') {
    return Math.min(was, is) > date_ms_min && Math.abs(was - is) <= moment_ms
  }
  if (typeof was !== 'string' || typeof is !== 'string') return false
  return was === '–' || Buffer.from(was).equals(Buffer.from(is))
}

function by_id(value: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(value) || value.length === 0) return value
  const ids = value.map((one: { id?: unknown } | null) => one?.id)
  if (!ids.every((id) => typeof id === 'string' && /^\w+:/.test(id))) return value
  return Object.fromEntries(value.map((one, at) => [ids[at], one]))
}

export function views_differ(before: View, after: View): Map<string, [unknown, unknown]> {
  const found = new Map<string, [unknown, unknown]>()
  const compare = (at: string, a: unknown, b: unknown) => {
    if (alike(a, b) || found.size > 200) return
    if (!inner(a) || !inner(b)) return void found.set(at, [a, b])
    const [one, other] = [by_id(a), by_id(b)]
    for (const name of new Set([...Object.keys(one), ...Object.keys(other)])) {
      compare(`${at} ${name}`, one[name], other[name])
    }
  }
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    compare(name, before.get(name), after.get(name))
  }
  return found
}

const latest_asks_max = 20

export async function told(world: World): Promise<View> {
  const { json } = await world.stage.ask('/api/sessions')
  const boards = ((json?.sessions ?? []) as unknown[]).length
  const asks = Math.min(latest_asks_max, 2 + Math.ceil(boards / 2))
  for (let count = 0; count < asks; count += 1) await world.stage.ask('/api/latest')
  return views_read(world, world.stage)
}
