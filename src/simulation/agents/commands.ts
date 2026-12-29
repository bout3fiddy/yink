import { commands, type Command } from '../../cli/command_names'
import type { Prng } from '../prng'
import { pick, pick_weighted, prng_fork } from '../outside/chance'
import type { Mark } from '../world/marks'
import type { Person } from '../world/person'
import { odd_value } from '../world/words'
import type { World } from '../world/world'
import { binding_break } from './binding_broken'
import { makings_boards } from './commands_boards'
import { makings_canvas } from './commands_canvas'
import { makings_web } from './commands_web'
import { makings_work } from './commands_work'
import { ledger_of } from './ledger'

export const yink_file = (world: World) => `${world.mac.home}/.local/bin/yink`

export type Done = {
  readonly code: number | null
  readonly signal: string | null
  readonly out: string
  readonly err: string
}

export type Leaves = { readonly mark: Mark; readonly where: 'chat' | 'todos' | 'workflows' |
  'sessions' | 'scene' }

export type Made = {
  readonly args: readonly string[]
  readonly input?: string | null
  readonly leaves?: Leaves
  readonly dry?: boolean
  readonly works?: boolean
  readonly fails?: boolean
  readonly odd?: boolean
  readonly done?: (json: Json) => void
  readonly judge?: (json: Json, code: number) => void
}
export type Json = Record<string, any>

export type Given = {
  readonly world: World
  readonly prng: Prng
  readonly by: Person
  readonly board: string
  readonly binding: string | null
  readonly cwd: string
  readonly events: readonly string[]
  readonly at_work?: boolean
  readonly ask: (args: readonly string[]) => Promise<Json | null>
}

export type Making = {
  readonly by: 'agent' | 'you' | 'both'
  readonly weight: number
  readonly make: (given: Given) => Promise<Made | null> | Made | null
}
export type Makings = { readonly [Name in Command]?: Making }

const makings_all = (): Makings =>
  ({ ...makings_boards, ...makings_canvas, ...makings_web, ...makings_work })

export const commands_excluded: { readonly [Name in Command]?: string } = {
  serve: 'it is the board itself, which world.board_start runs in every run',
  start: 'steps/setup.ts starts the board with it',
  'agent-host': 'the board runs it for every agent that is started',
  'whiteboard-listen': 'an agent in a terminal runs it for as long as it lives: by_hand.ts',
  'whiteboard-next': 'an agent in a terminal runs it to wait for each request: by_hand.ts',
  'whiteboard-wake': 'run with a receiver at its socket file: steps/agents/receivers.ts',
  install: 'steps/setup.ts answers its questions in a terminal',
  update: 'fetches a release, replaces the program and talks to launchctl',
  unpair: 'ends every device at once: steps/people.ts removes them one by one',
}

export function commands_uncovered(): Command[] {
  return commands.filter((command) =>
    makings_all()[command] === undefined && commands_excluded[command] === undefined)
}

export const bind = ({ binding }: Given) => binding === null ? [] : ['--binding', binding]

export function said(given: Given, kind: string, length_max: number, board: string | null) {
  const { world, prng, by } = given
  const over = by.kind === 'agent' && !by.allowed(board, world.clock.elapsed_ms())
  const tried = over ? 'a command, with the right of an ended agent' : null
  const mark = world.mark(kind, by, board, tried)
  if (given.binding !== null) mark.shown_on = given.board
  const text = world.words(prng, mark, length_max).replaceAll('\0', '')
  return { mark, text }
}

function carried({ world, events }: Given, name: string): boolean {
  const what = ({
    'whiteboard-crop': 'pictures', 'whiteboard-voice': 'sound', 'whiteboard-video': 'video',
    'whiteboard-take': 'take',
  } as const)[name]
  return what !== undefined && ledger_of(world).requests.some((one) =>
    one.id !== null && events.includes(one.id) && one[what] !== undefined)
}

export const drawer_there = ({ world, binding }: Given): boolean =>
  world.mac.files.text(`${binding}.drawer`) !== null

const chosen_of = new WeakMap<World, Map<string, number>>()

export async function command_made(
  given: Given, wanted?: Command,
): Promise<(Made & { name: Command }) | null> {
  const { prng, world, binding } = given
  const mine = Object.entries(makings_all()).filter(([, { by }]) =>
    by === 'both' || by === (binding === null ? 'you' : 'agent')) as [Command, Making][]
  const more = (one: string) => !given.at_work ? 1 : carried(given, one) ? 8
    : one === 'whiteboard-draw' && drawer_there(given) ? 5 : 1
  const chosen = chosen_of.get(world) ?? new Map<string, number>()
  chosen_of.set(world, chosen)
  const name = wanted ?? pick_weighted(prng, mine.map(([one, { weight }]) =>
    [one, weight * more(one) / (1 + (chosen.get(one) ?? 0))] as const))
  chosen.set(name, (chosen.get(name) ?? 0) + 1)
  const good = await makings_all()[name]!.make({ ...given, prng: prng_fork(prng, name) })
  if (good === null) return null
  const made = !world.calm && prng.chance(0.05) ? binding_break(given, good) : good
  const plain = ['whiteboard-key', 'pair', 'whiteboard-directives'].includes(name)
  const json = made.args.includes('--json') || (!plain && !world.calm && prng.chance(0.2))
  const args = [name, ...made.args, ...(json || plain ? [] : ['--json'])]
  if (world.calm || !prng.chance(0.1)) return { ...made, name, args }
  const odd = { works: false, fails: false, dry: false, odd: true, judge: undefined }
  return { ...made, name, args: oddly(prng, args), ...odd }
}

export function oddly(prng: Prng, args: readonly string[]): string[] {
  const [name, ...rest] = args
  const at = prng.below(rest.length + 1)
  const value = () => {
    const one = odd_value(prng)
    const text = typeof one === 'string' ? one : JSON.stringify(one) ?? String(one)
    return text.replaceAll('\0', '').slice(0, 3000)
  }
  return [name!, ...pick<() => string[]>(prng, [
    () => rest.map((one, place) => place === at ? value() : one),
    () => rest.filter((_, one) => one !== at),
    () => [...rest.slice(0, at), value(), ...rest.slice(at)],
    () => [...rest, `--${value()}`],
    () => [...rest, pick(prng, ['--help', '-h', '--', '-q', '--quiet', '--json', '-'])],
    () => [...rest, ...rest],
    () => [],
  ])()]
}
