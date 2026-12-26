// The person's own program that turns recordings into words, as `yink whiteboard-listen
// --transcriber` starts it: with one recording as its argument, or with one after another on its
// input. It is quick or slow, hears nothing, prints what is no words, or ends in the middle. What
// it was given and what it printed is kept, to be compared with what the board tells.

import { createHash } from 'node:crypto'
import { pick, pick_weighted } from '../outside/chance'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import { lines_read } from './wire'

export const transcriber_file = '/usr/local/bin/hears'

export type Hearing = {
  // The recording: the name of its file, and what was in it.
  readonly file: string
  readonly sound: string
  readonly program: Program
  // What it printed for it, once it did.
  words: string | null
  at_ms: number
}

const hearings_known = new WeakMap<World, Hearing[]>()
export function hearings_of(world: World): Hearing[] {
  const known = hearings_known.get(world) ?? []
  hearings_known.set(world, known)
  return known
}

export const sound_hash = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex')

type Way = 'well' | 'slow' | 'nothing' | 'odd' | 'ends' | 'hangs'
const ways: readonly (readonly [Way, number])[] = [
  ['well', 80], ['slow', 6], ['nothing', 5], ['odd', 4], ['ends', 3], ['hangs', 2],
]

// Within what is printed there may be anything; a line's end comes after it.
const odd_words: readonly ((words: string) => Buffer)[] = [
  (words) => Buffer.from(`${words}\0\x07\x1b[1m!`),
  (words) => Buffer.concat([Buffer.from(words), Buffer.from([0xff, 0xc3])]),
  (words) => Buffer.from(`  ${words}\t\u2028 `),
  (words) => Buffer.from(`${words} ${'and so on '.repeat(700)}`),
  (words) => Buffer.from(`${words} ${'and so on '.repeat(9000)}`),
]

// What a recording of a page holds is the words that were said into it.
function said_in(world: World, bytes: Uint8Array, random: Prng): string {
  const marks = world.marks.in(Buffer.from(bytes).toString('latin1'))
  const words = marks.length === 0 ? ['draw a box and'] : marks.map(({ word }) => word)
  return `${words.join(' ')} ${random.below(1000)}`
}

// Null when it is gone, as whoever wrote it down has ended meanwhile.
function recording(world: World, program: Program, file: string): Uint8Array | null {
  try {
    const { node } = world.mac.files.find(file, program.uid, 'look')
    return node?.kind === 'file' ? node.bytes() : null
  } catch {
    return null
  }
}

function hears(world: World, program: Program, file: string, after: (code: number) => void): void {
  const { random } = program
  const bytes = recording(world, program, file)
  if (bytes === null) return program.finish({ code: 1, signal: null, error: null })
  const hearing: Hearing = {
    file, sound: sound_hash(bytes), program, words: null, at_ms: world.clock.elapsed_ms(),
  }
  hearings_of(world).push(hearing)
  const way = world.calm ? 'well' : pick_weighted(random, ways)
  world.note(`${program.name} hears ${file.split('/').at(-1)}: ${way}`)
  if (way === 'hangs') return
  const ms = way === 'slow' ? random.between(3000, 90_000) : random.between(20, 3000)
  void world.clock.after(ms, program, () => {
    const said = said_in(world, bytes, random)
    if (way === 'ends') {
      program.output(1, Buffer.from(said.slice(0, random.below(said.length))))
      return program.finish({ code: 1, signal: null, error: null })
    }
    const words = way === 'nothing' ? Buffer.alloc(0)
      : way === 'odd' ? pick(random, odd_words)(said) : Buffer.from(said)
    hearing.words = words.toString()
    hearing.at_ms = world.clock.elapsed_ms()
    program.output(1, Buffer.concat([words, Buffer.from('\n')]))
    after(0)
  })
}

export function hears_live(world: World, program: Program): void {
  const end = (code: number) => program.finish({ code, signal: null, error: null })
  const [, one] = program.options.argv
  if (one !== undefined) return hears(world, program, one, end)
  lines_read(program, (file) => hears(world, program, file.trim(), () => {}), () => end(0))
}

export const hearing_install = (world: World): void =>
  void world.mac.install(transcriber_file, { live: (program) => hears_live(world, program) })
