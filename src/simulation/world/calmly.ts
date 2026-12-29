import { invite_ttl_ms } from '../../shared/multiplayer'
import { gone_with_program, of_the_program, place_key, written_by_agents } from './moves'
import { settled } from './run'
import { told, views_differ, views_read, type View } from './views'
import type { World } from './world'

type Thing = {
  readonly place: string
  readonly value: unknown
  readonly text: string
  readonly names: readonly string[]
}
type Things = ReadonlyMap<string, Thing>

const settle_ms = 1500
const told_ms_max = 3500
const value_chars_min = 4

const derived = /^(version|changes_count|answers_count|cursor|open_count|seq|epoch|rev|revision)$/
const made_from_others = [
  /^\/api\/(drawing\.json|whiteboard\/native\/scene|page-shots)\b/,
  /^\/api\/status (shapes_count|agent_revision|document_hash)$/,
  /^\/api\/multiplayer\/chat guest_shapes_count$/,
  /^\/api\/pairing\b/,
]

const ids_in = (text: string): string[] =>
  text.match(/zq[0-9a-z]{8}|[0-9a-f]{12,}|\b\w+:[\w-]{6,}|\bdefault\b/g) ?? []

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const called = (one: unknown): string[] =>
  ['name', 'label', 'file'].flatMap((name) => {
    const words = inner(one) ? one[name] : null
    return typeof words === 'string' && words.length >= value_chars_min ? [words] : []
  })

const about_of = (value: Record<string, unknown>): string[] =>
  ['id', 'session', 'board'].flatMap((name) =>
    typeof value[name] === 'string' ? [value[name]] : [])

function things_of(view: View): Map<string, Thing> {
  const things = new Map<string, Thing>()
  const add = (place: string, one: unknown, by: string, more: readonly string[]) => {
    const text = JSON.stringify(one) ?? ''
    const names = [...ids_in(`${place} ${by} ${text}`), ...called(one), ...more]
    things.set(`${place} ${by}`, { place, value: one, text, names })
  }
  const walk = (place: string, value: unknown, about: readonly string[]) => {
    if (!inner(value) || (Array.isArray(value) && !value.some(inner))) {
      if (Array.isArray(value) && value.length === 0) return
      const [name = ''] = place.split(' ').slice(-1)
      const said = JSON.stringify(value) ?? ''
      return add(place, value, '',
        [...about, name, ...(said.length >= value_chars_min ? [said] : [])])
    }
    if (!Array.isArray(value)) {
      const inside = [...about, ...about_of(value)]
      for (const [name, one] of Object.entries(value)) {
        if (!derived.test(name)) walk(`${place} ${name}`, one, inside)
      }
      return
    }
    value.forEach((one: unknown, at) => {
      const id = inner(one) && typeof one.id === 'string' ? one.id : null
      add(place, one, id ?? (ids_in(JSON.stringify(one) ?? '').join(' ') || `#${at}`), about)
    })
  }
  for (const [address, value] of view) walk(address, value, [])
  return things
}

const key_place = (place: string) => place.replace(/\?session=\S*/, '')
  .replace(/[0-9a-f-]{12,}|\w+:[\w-]{6,}/g, '…')
const exempt = [...made_from_others, ...of_the_program, ...written_by_agents]
const by_day = / days\b/
const ends_by_time = /^\/api\/multiplayer\/chat (invites|knocks|guests)\b/

type Since = (json: Record<string, unknown>) => string | null
const versioned: Since = ({ version, epoch }) => version === undefined ? null
  : `since=${String(version)}${epoch === undefined ? '' : `&epoch=${String(epoch)}`}`
const waits: ReadonlyMap<string, Since> = new Map([
  ...['/api/todos', '/api/follow', '/api/workflows', '/api/sessions', '/api/latest']
    .map((address): [string, Since] => [address, versioned]),
  ['/api/whiteboard/chat', ({ changes_count }) =>
    changes_count === undefined ? null : `since=${String(changes_count)}`],
])

type Wait = { readonly address: string; readonly since: string; told: boolean }

export class Calmly {
  private view: View = new Map()
  private things: Things = new Map()
  private readonly moving = new Set<string>()
  private waiting: Wait[] = []
  private program: World['server'] = null
  private release = ''
  private told_by: World['server'] = null
  private day = ''

  constructor(private readonly world: World) {}

  async begin(): Promise<void> {
    const { world } = this
    this.told_by = world.server
    const first = things_of(await told(world))
    await settled(world, settle_ms)
    world.writes = []
    this.day = this.today()
    this.view = await views_read(world, world.stage)
    this.things = things_of(this.view)
    for (const { place } of changed(first, this.things).values()) this.moving.add(key_place(place))
  }

  before(): void {
    const { world, view } = this
    this.program = world.server
    this.release = world.release()
    this.waiting = []
    for (const [address, value] of view) {
      const [path = '', query] = address.split('?')
      if ((query !== undefined) !== (path === '/api/whiteboard/chat')) continue
      const since = waits.get(path)?.(value as Record<string, unknown>) ?? null
      if (since === null) continue
      const wait: Wait = { address, since, told: false }
      this.waiting.push(wait)
      void world.stage.ask(`${path}?${query === undefined ? '' : `${query}&`}${since}`)
        .then(() => (wait.told = true))
    }
  }

  private today(): string {
    return new Date(this.world.mac.date_ms()).toDateString()
  }

  async after(step: string): Promise<void> {
    const { world, program } = this
    await settled(world, settle_ms)
    if (!world.serving()) return
    const before = world.writes?.length ?? 0
    const day = this.today()
    const { server } = world
    const now = await (server === this.told_by ? views_read(world, world.stage) : told(world))
    this.told_by = server
    const things = things_of(now)
    if (world.server === program) await this.told_check(step, now)
    if (!world.much_went_on && world.release() === this.release) {
      this.unnamed_check(step, things, [...exempt,
        ...(world.server === program ? [] : gone_with_program),
        ...(this.today() === this.day ? [] : [by_day]),
        ...(world.mac.date_ms() === world.clock.date_ms() ? [] : [ends_by_time])])
    }
    world.much_went_on = false
    world.writes = world.writes?.slice(before) ?? []
    this.day = day
    this.view = now
    this.things = things
  }

  private unnamed_check(step: string, now: Things, exempt: readonly RegExp[]): void {
    const writes = this.world.writes ?? []
    const all = writes.join('\n')
    for (const [at, { place }] of changed(this.things, now)) {
      const [before, after] = [this.things.get(at), now.get(at)]
      const key = key_place(place)
      if (before === undefined || this.moving.has(key)) continue
      if (exempt.some((one) => one.test(key))) continue
      const by_itself = after === undefined ? this.over(before) || this.made_room(before, now)
        : moved_by_itself(at, before, after, exempt)
      if (by_itself) continue
      if ([...before.names, ...after?.names ?? []].some((name) => all.includes(name))) continue
      const how = after === undefined ? 'gone' : 'changed'
      this.world.finding('a change touches only what it names', `${how} unnamed: ${key}`,
        `Something in ${key} ${how === 'gone' ? 'is gone' : 'changed'}, though nothing named it.`,
        `after “${step}”\n${at}\nwas ${before.text.slice(0, 700)}\nis ${after?.text.slice(0, 700)
        }\nasked meanwhile:\n${writes.map((one) => one.slice(0, 300)).join('\n').slice(0, 2000)}`)
    }
  }

  private over({ value }: Thing): boolean {
    if (!inner(value)) return false
    const { expires_ms, knocked_ms } = value
    const until_ms = typeof knocked_ms === 'number' ? knocked_ms + invite_ttl_ms : expires_ms
    return typeof until_ms === 'number' && until_ms <= this.world.mac.date_ms()
  }

  private made_room({ place, value }: Thing, now: Things): boolean {
    const time = (one: unknown) => inner(one) && typeof one.at_ms === 'number' ? one.at_ms : null
    const at_ms = time(value)
    const count = [...this.things.values()].filter((one) => one.place === place).length
    const there = [...now.values()].filter((one) => one.place === place)
    return at_ms !== null && there.length >= count &&
      there.every((one) => (time(one.value) ?? 0) >= at_ms)
  }

  private async told_check(step: string, now: View): Promise<void> {
    const { world } = this
    const late = () => this.waiting.filter(({ address, since, told }) => {
      const value = now.get(address)
      if (told || value === undefined) return false
      return waits.get(address.split('?')[0]!)!(value as Record<string, unknown>) !== since
    })
    if (late().length === 0) return
    await settled(world, told_ms_max - settle_ms)
    for (const { address, since } of late()) {
      const place = key_place(address)
      world.finding('whoever waits is told', `not told: ${place}`,
        `A page that waits at ${place} was not told of a change within ${told_ms_max / 1000} s.`,
        `after “${step}”\nit had ${since}\nthere is ${
          JSON.stringify(now.get(address))?.slice(0, 600)}`)
    }
  }
}

function moved_by_itself(at: string, was: Thing, now: Thing, exempt: readonly RegExp[]): boolean {
  const places = views_differ(new Map([[at, was.value]]), new Map([[at, now.value]]))
  return [...places.keys()].every((place) => exempt.some((one) => one.test(place_key(place))))
}

function changed(was: Things, now: Things): Map<string, Thing> {
  const found = new Map<string, Thing>()
  for (const [at, thing] of was) if (now.get(at)?.text !== thing.text) found.set(at, thing)
  for (const [at, thing] of now) if (!was.has(at)) found.set(at, thing)
  return found
}
