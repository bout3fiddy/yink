// What a command tells, against what the board itself holds, and what a page open there shows. It
// is compared when both are the same before the command and after it.

import { agents_shown_max } from '../../shared/addressed'
import type { World } from '../world/world'
import { after } from './claude'
import type { Json, Made } from './commands'
import { file_text } from './commands_canvas'
import {
  drawing_mark, drawing_now, edit_look, found_look, map_look, scene_look, shown_look,
  type Drawing,
} from './drawing_told'
import { files_mark, schema_look, telemetry_look } from './files_told'
import { ledger_of } from './ledger'

type Command = Made & { readonly name: string }
type Ends = (told: Json) => Promise<void>

// Where the board tells the same, and the list of either that is to be one.
type Reads = {
  readonly at: (board: string) => string
  readonly list: string
  // How many of them the board tells of there.
  readonly most?: number
}

const reads: { readonly [name: string]: Reads } = {
  'session-list': { at: () => '/api/sessions', list: 'sessions' },
  'project-list': { at: () => '/api/sessions', list: 'projects' },
  'todo-list': { at: () => '/api/todos', list: 'items' },
  'workflow-list': { at: () => '/api/workflows', list: 'workflows' },
  'whiteboard-members': {
    at: (board) => `/api/whiteboard/chat?session=${board}`, list: 'members',
    most: agents_shown_max,
  },
}
const drawings = new Set([
  'whiteboard-scene', 'whiteboard-map', 'whiteboard-edit', 'whiteboard-show',
])
// Those that read files themselves, and where these are.
const files = new Map([['telemetry-summary', '/telemetry/'], ['feed-schema', '/feeds/']])
// In how many of the runs of a command a page is opened to look, while more goes on.
const look_chance = 0.3
const wrongs_max = 6

// The value of an option written as one word with its name.
const given = (args: readonly string[], name: string): string | undefined =>
  args.find((one) => one.startsWith(`${name}=`))?.slice(name.length + 1)

function board_named(world: World, { args }: Command): string | null {
  const binding = after(args, '--binding')
  return after(args, '--session') ?? after(args, '--board') ??
    ledger_of(world).agents.get(binding ?? '')?.board ?? null
}

// Begins as the command does. What it gives is called with what the command told.
export function told_check(world: World, made: Command): Ends {
  const board = board_named(world, made)
  const one = reads[made.name]
  if (one !== undefined) return list_check(world, made, one, board ?? '')
  if (made.name === 'status') return status_check(world, made, board ?? 'default')
  const part = files.get(made.name)
  if (part !== undefined) return files_check(world, made, part)
  if (drawings.has(made.name) && board !== null &&
    (world.calm || world.stage.program.random.chance(look_chance))) {
    return drawing_check(world, made, board)
  }
  return async () => {}
}

function told_wrong(world: World, { name, args }: Command, about: string): void {
  world.finding('the rest keeps working', `tells something else: ${name}`,
    `The command ${name} does not tell what the board holds.`, `yink ${args.join(' ')}\n${about}`)
}

function list_check(
  world: World, made: Command, { at, list, most = Infinity }: Reads, board: string,
): Ends {
  const read = async () => {
    const { ok, json } = await world.stage.ask(at(board))
    if (!ok || json === null) return null
    const all = (json as Json)[list] as Json[] ?? []
    // An agent is told of the workflows of its own board.
    return list === 'workflows' && made.args.includes('--binding')
      ? all.filter((one) => one.board === board) : all
  }
  // Whose board it is about is not known of a private file that is no agent's here.
  const nobody = board === '' && made.args.includes('--binding')
  const first = read()
  return async (told) => {
    const [before, now] = [await first, await read()]
    if (nobody || before === null || !Bun.deepEquals(before, now)) return
    const ids = (all: Json[]) => JSON.stringify(all.map(({ id }) => id))
    let said = (told[list] as Json[] ?? []).slice(0, most)
    if (ids(said) !== ids(before) && !world.calm) {
      // One more may have come after the command had asked, and before the first look had.
      const { json } = await world.command([...made.args])
      if (json === null || !Bun.deepEquals(before, await read())) return
      said = (json[list] as Json[] ?? []).slice(0, most)
    }
    if (ids(said) !== ids(before)) {
      return told_wrong(world, made, `told ${ids(said)}\nheld ${ids(before)}`)
    }
    before.forEach((held, place) => same_told(world, made, said[place]!, held, String(held.id)))
  }
}

function same_told(world: World, made: Command, told: Json, held: Json, about: string): void {
  const wrong = Object.entries(told).find(([name, value]) =>
    name in held && !Bun.deepEquals(value, held[name]))
  if (wrong === undefined) return
  told_wrong(world, made, `${about} ${wrong[0]}: told ${JSON.stringify(wrong[1])
    }, held ${JSON.stringify(held[wrong[0]])}`)
}

function status_check(world: World, made: Command, board: string): Ends {
  const read = async () => (await world.stage.ask(`/api/status?session=${board}`)).json as Json
  const first = read()
  return async (told) => {
    const [before, now] = [await first, await read()]
    if (before === null || !Bun.deepEquals(before, now)) return
    const { status: _, code: __, ...said } = told
    same_told(world, made, said, before, board)
  }
}

function files_check(world: World, made: Command, part: string): Ends {
  const before = files_mark(world, part)
  return async (told) => {
    if (files_mark(world, part) !== before) return
    const wrongs: string[] = []
    const wrong = (what: string) => void wrongs.push(what)
    if (made.name === 'feed-schema') schema_look(world, told, wrong)
    else telemetry_look(world, told, Number(after(made.args, '--days') ?? 7), wrong)
    if (wrongs.length > 0) told_wrong(world, made, wrongs.join('\n'))
  }
}

function drawing_check(world: World, made: Command, board: string): Ends {
  const first = drawing_mark(world, board)
  return async (told) => {
    const before = await first
    const edited = ['whiteboard-edit', 'whiteboard-show'].includes(made.name)
    // What others drew meanwhile cannot be told from what the edit did.
    if (before === undefined || (edited && !world.calm)) return
    const drawing = await drawing_now(world, board)
    if (drawing === null || (!edited && before !== await drawing_mark(world, board))) return
    const wrongs: string[] = []
    if (told.session !== board) wrongs.push(`told of ${told.session}, not of ${board}`)
    look(world, made, told, drawing, (what) => void wrongs.push(what))
    if (wrongs.length > 0) told_wrong(world, made, wrongs.slice(0, wrongs_max).join('\n'))
  }
}

function look(
  world: World, { name, args, input }: Command, told: Json, drawing: Drawing,
  wrong: (what: string) => void,
): void {
  const read = (text: string | null | undefined) => JSON.parse(text ?? '{}') as Json
  if (name === 'whiteboard-scene') {
    const file = told.scene_path as string
    const area = given(args, '--area')
    const page = after(args, '--page') ?? told.page as string | undefined
    const scene = file_text(world, file)
    // Somebody may have put something else in the place of its folder meanwhile.
    if (scene === null) return world.calm ? wrong(`no scene at ${file}`) : undefined
    return scene_look(drawing, read(scene), { area, page }, wrong)
  }
  if (name === 'whiteboard-edit') {
    const file = after(args, '--file') ?? '-'
    return edit_look(drawing, read(file === '-' ? input : file_text(world, file)), told, wrong)
  }
  if (name === 'whiteboard-show') {
    return shown_look(drawing, file_text(world, after(args, '--file') ?? '') ?? '', told, wrong)
  }
  const find = given(args, '--find')
  if (find === undefined) map_look(world, drawing, told, wrong)
  else found_look(drawing, told, { find, only: after(args, '--page') }, wrong)
}
