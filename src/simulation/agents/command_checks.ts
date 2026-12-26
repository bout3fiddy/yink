// Runs a command as a program of its own, and says whether what came of it can be right: it ends,
// it says why when it fails, it did what it says it did, and nothing when it says it did not.

import type { Program } from '../outside/program'
import type { Person } from '../world/person'
import { settled } from '../world/run'
import { whole_check } from '../world/whole'
import { by_program } from '../world/words'
import type { World } from '../world/world'
import { asks_check } from './command_asks'
import { yink_file, type Json, type Leaves, type Made } from './commands'
import { makers_look } from '../steps/requests/makers'
import { told_check } from './command_told'
import { changes_asked, gave_noted } from './commands_given'
import { untroubled } from './untroubled'

export type Who = {
  readonly world: World
  readonly by: Person
  readonly cwd: string
  readonly env: Record<string, string | undefined>
  readonly parent?: Program
}
type Asked = { readonly args: readonly string[]; readonly input?: string | null }

// Longer than anything a command may be asked to wait for.
const ends_ms_max = 20 * 60_000
const exits = new Set([0, 1, 2, 3, 4, 5])
const inner = /^\s+at .+:\d+|\b(Assertion|Type|Reference|Range|Syntax)Error\b|\[object Object\]/m
// Words such as “1 boards” at the beginning of what is said. Names people gave come later.
const one_of_several = /^1 (?!is\b|was\b|has\b|this\b)[a-z]+[a-rt-z]s\b/
// Those print what they were asked for, and no word on how it went.
const plain = new Set(['whiteboard-key', 'pair', 'whiteboard-directives'])

export function command_start(
  { world, by, cwd, env, parent }: Who, { args, input }: Asked,
  // Whether that is all there is to read.
  whole = true,
): Program {
  const child = world.mac.start(yink_file(world), args, {
    name: `yink ${args[0] ?? ''}`, env, cwd, stdin: input == null ? 'none' : 'open',
    ...(parent && { parent }),
  })
  // One that names no private file does what the person at the computer may.
  world.person_is(child, args.includes('--binding') ? by : world.you)
  if (input != null) {
    child.input(Buffer.from(input))
    if (whole) child.input(null)
  }
  return child
}

export function printed_json(out: string): Json | null {
  try {
    return JSON.parse(out) as Json
  } catch {
    return null
  }
}

// How commands are used is told to anyone, whatever else is given.
const told_to_anyone = ({ name, args }: { name: string; args: readonly string[] }) =>
  name === 'whiteboard-directives' || args.includes('--help') || args.includes('-h')

// How long the program that looks after an agent takes to end, once the agent has no place on the
// board any more.
const host_ends_ms = 2000

// Whether the agent that gave a command ends just then, as anybody may end one while it works: its
// private file is taken away at once, and what its programs still do is refused.
async function agent_ends(world: World, child: Program): Promise<boolean> {
  let host = child.options.parent ?? null
  while (host !== null && !host.options.argv.includes('agent-host')) {
    host = host.options.parent ?? null
  }
  if (host === null) return false
  if (!host.gone) await settled(world, host_ends_ms)
  return host.gone
}

export async function command_judged(
  world: World,
  made: Made & { readonly name: string },
  child: Program,
): Promise<void> {
  const well = untroubled(world)
  const gave = gave_noted(world, made, child)
  const tells = told_check(world, made)
  const line = made.args.join(' ').slice(0, 600)
  const from_ms = world.clock.elapsed_ms()
  const late = world.clock.after(ends_ms_max, null, () => {
    // It stands still while its computer sleeps.
    if (child.gone || world.mac.asleep_until_ms > from_ms) return
    world.finding('every request is done once', `never ends: ${made.name}`,
      `The command ${made.name} still runs after 20 minutes.`, line)
  })
  await new Promise<void>((ended) => void child.on_end.add(() =>
    void world.clock.after(0, null, ended)))
  world.clock.cancel(late)
  const { code, signal } = child.ending!
  const { out, err } = child.printed
  gave.code = code
  gave.changes = changes_asked(world, gave)
  world.note(`${made.name} ${child.pid}: ${signal ?? code}`)
  // Somebody ended it, or its computer did.
  if (signal !== null || code === null || code > 128) return
  const shown = `${line}\n${out.slice(0, 600)}${err.slice(0, 600)}`
  said_check(world, made, { code, out, err }, line)
  const json = printed_json(out)
  whole_check(world, 'Whoever runs it', `yink ${made.name}`, json ?? out)
  if (code === 0) makers_look(world, `yink ${made.name}`, json)
  if (!made.odd && !made.fails) asks_check(world, made, child, code === 0 ? json : null)
  if (made.fails && code === 0 && !told_to_anyone(made)) {
    world.finding('nobody changes what is not theirs', `works without a right: ${made.name}`,
      `The command ${made.name} did its work with a private file that is no good.`, shown)
  }
  if (code === 0 && json !== null) {
    made.done?.(json)
    if (!told_to_anyone(made)) await tells(json)
  }
  // Its folder may be gone, when the board was renamed: that is told of where it happens.
  const { node } = world.mac.files.find(child.cwd, 0, 'look')
  if (made.works !== false && node !== undefined && node !== null && well() &&
    (code === 0 || !(await agent_ends(world, child)))) {
    world.works(`run ${made.name}`, { ok: code === 0, status: code, text: shown })
  }
  if (json !== null && well()) made.judge?.(json, code)
  if (made.leaves !== undefined && well()) await leaves_check(world, made, code === 0, shown, well)
}

export function said_check(
  world: World,
  { name, args }: Made & { readonly name: string },
  { code, out, err }: { code: number; out: string; err: string },
  shown: string,
): void {
  const all = `${out}\n${err}`
  const wrong = (what: string, words: string): void => {
    world.finding('the rest keeps working', `${what}: ${name}`, words,
      `yink ${shown}\nended with ${code}\n${all.slice(0, 1200)}`)
  }
  if (args.some((one) => ['--help', '-h'].includes(one))) return
  if (inner.test(all)) wrong('inner words', `The command ${name} shows its inner workings.`)
  const [odd] = by_program.exec(all) ?? []
  if (odd !== undefined && !shown.includes(odd)) {
    wrong(`says ${odd}`, `The command ${name} says “${odd}”.`)
  }
  if (!exits.has(code)) wrong(`ends with ${code}`, `The command ${name} ended with ${code}.`)
  if (code !== 0 && all.trim() === '') {
    wrong('silent', `The command ${name} fails and says nothing.`)
  }
  // Said to a person: one of something is not called several.
  const one = args.includes('--json') ? null : one_of_several.exec(out)
  if (one !== null) wrong('one of several', `The command ${name} says “${one[0].trim()}”.`)
  if (!args.includes('--json') || plain.has(name)) return
  const json = printed_json(out)
  if (json === null) return wrong('no answer', `The command ${name} does not answer as data.`)
  if ((json.status === 'success') !== (code === 0)) {
    return wrong('two answers', `The command ${name} says ${json.status} and ends with ${code}.`)
  }
  if (code === 0) return
  const { message, code: named, next_action: next } = json
  const words = [message, named, next?.command ?? next?.message]
  if (words.every((one) => typeof one === 'string' && one.trim() !== '')) return
  wrong('no reason', `The command ${name} does not say why it failed and what to do next.`)
}

const places: { readonly [Where in Leaves['where']]: (board: string) => string } = {
  chat: (board) => `/api/whiteboard/chat?session=${board}`,
  todos: () => '/api/todos',
  workflows: () => '/api/workflows',
  sessions: () => '/api/sessions',
  scene: (board) => `/api/whiteboard/native/scene?session=${board}`,
}

// The board also shows which commands an agent runs, or asks to run. That is not what they did.
function said_there(text: string, word: string): boolean {
  const said = JSON.parse(text, (key, value: unknown) =>
    key === 'question' || typeof value === 'string' && /yink [a-z]+-/.test(value)
      ? undefined : value) as unknown
  return JSON.stringify(said).includes(word)
}

async function leaves_check(
  world: World,
  { leaves, dry, name, args }: Made & { readonly name: string },
  ok: boolean,
  shown: string,
  well: () => boolean,
): Promise<void> {
  const { mark, where } = leaves!
  const { ok: read, text } = await world.stage.ask(places[where](mark.board ?? ''))
  if (!read || !well()) return
  const there = said_there(text, mark.word)
  if (ok && dry !== true) {
    return world.works(`keep what ${name} wrote`, { ok: there, status: 0, text: shown })
  }
  // One whose right was taken while it waited for an answer cannot be told how it went.
  const right_taken = args.includes('--wait') && shown.includes('"not_authorized"')
  // One that says it cannot know whether it was done says no more than is so.
  if (!there || right_taken || /"code":"(\w+_)?unconfirmed"/.test(shown)) return
  world.finding('every request is done once', `done all the same: ${name}`,
    dry === true ? `The command ${name} was to try only, and did it.`
      : `The command ${name} said it failed, and did it all the same.`, shown)
}
