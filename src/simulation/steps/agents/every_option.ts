// Every command that was given in the run is given again and again, each time with one of its
// options another way: left out, twice, empty, of the wrong kind, or with a file that is no such
// file. Whatever comes of it: it ends soon, a refusal says in a few words why, and nothing that
// was refused is found anywhere afterwards.

import path from 'node:path'
import { command_start, printed_json, said_check } from '../../agents/command_checks'
import { given_kinds, type Gave } from '../../agents/commands_given'
import { ledger_of } from '../../agents/ledger'
import { shuffled } from '../../outside/chance'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import { texts_around, texts_empty } from '../../world/classes'
import type { Mark } from '../../world/marks'
import { anywhere } from '../../world/person'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { limits_named } from '../requests/source_limits'
import { command_anew } from './command_limits'
import { all_rests, awake, ended, switches_off } from './terminal'

const tries_max = 160
const soon_ms = 90_000
const folder = 'notes/tried'
// These end or replace the board, or wait for somebody.
const left_out = /^(stop|start|install|update|pair|whiteboard-(listen|next|wake))$/
// The longest a command may be asked to wait.
const waits = /^--(wait|timeout)/
const said_max = 600
const file_bytes_max = 5_000_000

type Way = { readonly how: string; readonly args: readonly string[]; readonly file?: string }
// One option of a command: where it stands, and its value where it has one.
type Option = { readonly at: number; readonly name: string; readonly value: string | null }

function options_in(args: readonly string[]): Option[] {
  return args.flatMap((one, at): Option[] => {
    if (!/^--\w/.test(one)) return []
    const [, name = one, joined] = /^(--[\w-]+)=([^]*)$/.exec(one) ?? []
    const next = args[at + 1]
    return [{ at, name, value: joined ?? (next === undefined || /^--\w/.test(next) ? null : next) }]
  })
}

const joined = (args: readonly string[], { at }: Option) => /^--[\w-]+=/.test(args[at]!)

function with_value(args: readonly string[], option: Option, value: string): string[] {
  if (joined(args, option)) {
    return args.map((one, at) => at === option.at ? `${option.name}=${value}` : one)
  }
  return args.map((one, at) => at === option.at + 1 ? value : one)
}

const without = (args: readonly string[], option: Option): string[] =>
  args.filter((_, at) => at !== option.at &&
    (option.value === null || joined(args, option) || at !== option.at + 1))

// What stands where a file is meant to be.
function files_odd(world: World, prng: Prng, words: string, like: Buffer): Map<string, string> {
  const { files, home } = world.mac
  // Each has its own, as what stands in it may be a private file.
  const place = `${home}/${folder}/${prng.below(1e9)}`
  const all = new Map([
    ['a folder', place], ['a file that is not there', `${place}/gone.txt`],
    ['a file below a file', `${place}/plain.txt/more`],
  ])
  const put = (how: string, name: string, contents: string | Uint8Array, mode = 0o600) => {
    all.set(how, `${place}/${name}`)
    return files.make_file(`${place}/${name}`, contents, mode)
  }
  put('a file with words', 'plain.txt', `${words}\n`)
  put('a file with nothing in it', 'empty.txt', '')
  put('a file of blanks', 'blank.txt', ' \n\t\n ')
  put('a file nobody may read', 'closed.txt', `${words}\n`, 0)
  put('a file that is no text', 'odd.txt', Buffer.from([0xff, 0xfe, 0xc3, 0x28, 0x00, 0x61]))
  put('a file cut off within a letter', 'cut.txt', Buffer.from(`${words} é`).subarray(0, -1))
  put('a pipe', 'pipe.txt', '').pipe = true
  put('a file named as a secret is', '.env', `KEY=${words}\n`)
  files.make_link(`${place}/linked.txt`, `${place}/.env`)
  all.set('a link to a file named as a secret is', `${place}/linked.txt`)
  files.make_link(`${place}/round.txt`, `${place}/round.txt`)
  all.set('a link to itself', `${place}/round.txt`)
  const sizes = [...limits_named().keys()].filter((size) =>
    size > like.length && size < file_bytes_max)
  for (const size of shuffled(prng, sizes).slice(0, 3)) {
    for (const more of [0, 1]) {
      put(`a file of ${size} bytes${more === 0 ? '' : ' and one'}`, `size-${size + more}.txt`,
        Buffer.concat([like, Buffer.alloc(size + more - like.length, 0x20)]))
    }
  }
  return all
}

function ways_of(world: World, prng: Prng, { made: { args }, cwd }: Gave, word: string): Way[] {
  const ways: Way[] = [{ how: 'nothing at all', args: args.slice(0, 1) }]
  for (const option of options_in(args)) {
    const { name, value } = option
    const add = (how: string, next: readonly string[]) => ways.push({ how: `${name} ${how}`,
      args: next })
    add('left out', without(args, option))
    add('twice', [...args, ...args.slice(option.at, option.at +
      (value === null || joined(args, option) ? 1 : 2))])
    if (value === null || waits.test(name)) continue
    add('without its value', args.filter((_, at) => at !== option.at + 1))
    const is_number = /^-?\d+$/.test(value)
    const odd = is_number ? ['0', '-1', '1.5', '1e9', '99999999999999999999', 'x', 'NaN', '٣']
      : [String(prng.below(1000)), ...texts_around(prng, word).map((one) => one.value)]
    for (const next of [...odd, ...texts_empty(prng).map((one) => one.value)]) {
      add(`is ${JSON.stringify(next).slice(0, 60)}`, with_value(args, option, next))
    }
    const file = path.resolve(cwd, value)
    const like = value === '' ? null : world.mac.files.read(file)
    if (!/file|path|folder|out/.test(name) && like === null) continue
    for (const [how, one] of files_odd(world, prng, word, Buffer.from(like ?? word))) {
      ways.push({ how: `${name} names ${how}`, args: with_value(args, option, one), file: one })
    }
  }
  // The command line of a program holds no zero, and half a letter is another sign there.
  return ways.filter(({ args: all }) => !all.some((one) => /\0|\p{Cs}/u.test(one)))
}

type Tried = Way & { readonly marks: readonly Mark[]; readonly name: string }

const staffed = (world: World, board: string): boolean =>
  [...ledger_of(world).agents.values()].some((one) => one.board === board)

function refusal_check(world: World, { name, how, args }: Tried, child: Program): void {
  const { code } = child.ending!
  const { out, err } = child.printed
  const line = `yink ${args.join(' ').slice(0, 600)}`
  // One that shows its inner workings is told of by itself.
  const said = printed_json(out)?.message as unknown ?? err.trim()
  if (typeof said !== 'string' || said.length <= said_max || /\n\s+at /.test(said)) return
  world.finding('a refusal is said in a few words', `refused at length: ${name}`,
    `The command ${name} says more than a few words when it refuses (${how}).`,
    `${line}\nended with ${code}\n${said.slice(0, 1200)}`)
}

// Runs one and waits for it, no longer than any may take that is not told to wait.
async function tried(world: World, gave: Gave, one: Tried): Promise<'taken' | 'refused' | null> {
  const { by, cwd, env, made: { input } } = gave
  const child = command_start({ world, by, cwd, env }, { args: one.args, input })
  let late = false
  const { clock, mac } = world
  const from_ms = clock.elapsed_ms()
  const looks = () => {
    const now_ms = clock.elapsed_ms()
    // Nothing runs while its computer sleeps.
    const left_ms = soon_ms - (now_ms - from_ms - mac.slept_between(from_ms, now_ms))
    if (left_ms > 0) {
      end = clock.after(Math.max(0, mac.asleep_until_ms - now_ms) + left_ms, null, looks)
      return
    }
    late = true
    world.finding('every request ends', `does not end soon: ${one.name} ${one.how.replace(
      / (is|of|names) .*/, '')}`, `The command ${one.name} still runs after ${soon_ms / 1000} s: ` +
      `${one.how}.`, `yink ${one.args.join(' ').slice(0, 900)}`)
    child.signal('SIGKILL')
  }
  let end = clock.after(soon_ms, null, looks)
  await ended(world, child)
  clock.cancel(end)
  const { code } = child.ending!
  if (late || code === null || code > 128) return null
  const { out, err } = child.printed
  said_check(world, { ...one, args: one.args }, { code, out, err },
    `${one.args.join(' ').slice(0, 600)} (${one.how})`)
  if (code !== 0) refusal_check(world, one, child)
  return code === 0 ? 'taken' : 'refused'
}

async function every_option(world: World, prng: Prng): Promise<void> {
  await awake(world)
  if (!world.serving()) return
  const kinds = given_kinds(world, ({ made, code }) =>
    code !== null && !made.odd && !left_out.test(made.name) && !switches_off(world, made))
  const refused: Tried[] = []
  let count = 0
  // Such words may become the name of anything, which others then see.
  const all = kinds.flatMap((gave) =>
    ways_of(world, prng, gave, world.mark('option', gave.by, anywhere).word)
      .map((way) => ({ gave, way })))
  for (const { gave, way } of shuffled(prng, all).slice(0, tries_max)) {
    // With words of its own, by which it is known what became of it.
    const { args, kept } = command_anew(world, prng, way)
    const one = { ...way, args, marks: world.marks.in(args.join(' ')), name: gave.made.name }
    const end = await tried(world, gave, one)
    // Where answers are lost a command cannot know what became of it.
    if (end === 'refused' && world.network.loses_answer === null) refused.push(one)
    if (end === 'taken') kept()
    count += 1
  }
  world.note(`${count} of ${all.length} other ways of ${kinds.length} commands, ${
    refused.length} refused`)
  await settled(world, 500)
  const { sessions } = await boards_list(world.stage)
  for (const { id } of sessions) if (staffed(world, id)) await all_rests(world, prng, id)
  await kept_nowhere(world, refused)
}

async function kept_nowhere(world: World, refused: readonly Tried[]): Promise<void> {
  const views = [...await told(world)]
  const text = JSON.stringify(views)
  for (const { marks, name, how, args } of refused) {
    const mark = marks.find(({ word }) => text.includes(word))
    if (mark === undefined) continue
    const place = views.find(([, view]) => JSON.stringify(view).includes(mark.word))?.[0] ?? ''
    world.finding('every request is done once', `refused, and kept: ${name} ${
      place.replace(/\?.*/, '')}`, `The command ${name} said no, and did it all the same (${how}).`,
    `yink ${args.join(' ').slice(0, 900)}\n${place}`)
  }
}

export const every_option_steps: readonly Step[] = [
  { name: 'each command is given each option in other ways', weight: 3, calm: 4, much: true,
    run: every_option },
]
