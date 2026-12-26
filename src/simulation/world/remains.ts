// What a program leaves behind while nothing goes on: on the disk, and in its own hands.

import { database_rows } from '../outside/database'
import type { FileNode } from '../outside/files'
import type { Program } from '../outside/program'
import { may_write } from './person'
import type { World } from './world'

type Kept = { readonly file: string; readonly node: FileNode; readonly text: string }

// What an agent has in hand is kept by its own host, beside its private file, whatever the board
// says to it (work_kept_file, src/server/agent_sleep.ts).
const is_own_work = (file: string) => /\/agents\/[^/]+\.work$/.test(file)
const is_log = (file: string) => /\.log(\.\d+)?$|telemetry/.test(file)
// Of one kind, besides those for each board and program there is. Without a leak there are seven.
const timers_max = 25
const files_open_max = 3

// All files of the computer that Yink wrote, as text.
function* files_kept(world: World): Generator<Kept> {
  const own = [`${world.place.data}/`, `${world.place.home}/`, `${world.mac.home}/`]
  for (const { file, node } of world.mac.files.all()) {
    if (node.kind !== 'file' || !own.some((folder) => file.startsWith(folder))) continue
    // Numbers for a dashboard are written by the person's own programs.
    if (file.startsWith(`${world.place.data}/feeds/`)) continue
    const text = node.database === null ? Buffer.from(node.bytes()).toString('latin1')
      : JSON.stringify(database_rows(node, file))
    yield { file, node, text }
  }
}

export function remains_check(world: World): void {
  const secrets = world.secrets.size === 0 ? null : new RegExp([...world.secrets.keys()].join('|'))
  for (const kept of files_kept(world)) {
    tried_check(world, kept)
    if (secrets !== null) secrets_check(world, kept, secrets)
  }
  for (const program of world.mac.programs.values()) held_check(world, program)
}

// What was tried by somebody who may not is nowhere on the disk. A log may say that they tried.
function tried_check(world: World, { file, text }: Kept): void {
  if (is_log(file) || !file.startsWith(world.place.data)) return
  for (const mark of world.marks.in(text)) {
    if (mark.nowhere !== undefined) {
      world.finding('nobody sees what is not theirs', `kept: said ${mark.nowhere}`,
        `Words that were said ${mark.nowhere} are kept.`, `${mark.word} in ${file}`)
    }
    if (mark.refused !== undefined && !(mark.author.kind === 'agent' && is_own_work(file))) {
      world.finding('a refused request changes nothing', `kept: refused at ${mark.refused}`,
        `${mark.refused} refused a ${mark.kind}, and it was kept all the same.`,
        `${mark.word} in ${file}`)
    }
    if (mark.tried === null || may_write(mark)) continue
    const name = file.split('/').at(-1)
    world.finding('nobody changes what is not theirs',
      `kept: tried by ${mark.author.kind} at ${mark.tried}`,
      `Words sent by ${mark.author.kind} to ${mark.tried} were kept in ${name}.`,
      `${mark.word} by ${mark.author.name} in ${file}`)
  }
}

// A secret is not said in a log, and is in no file that others on the computer may read.
function secrets_check(world: World, { file, node, text }: Kept, secrets: RegExp): void {
  const [word] = secrets.exec(text) ?? []
  if (word === undefined) return
  const { what } = world.secrets.get(word)!
  const name = file.split('/').at(-1)
  if (is_log(file)) {
    world.finding('nobody sees what is not theirs', `secret in a log: ${what} in ${name}`,
      `The ${what} is written in ${name}.`, file)
  }
  if ((node.mode & 0o044) === 0 || !world.mac.files.reached_by_others(file)) return
  world.finding('nobody sees what is not theirs', `secret open to others: ${what} in ${name}`,
    `The ${what} is in ${name}, which everybody on the computer may read.`,
    `${file} has the mode ${node.mode.toString(8)}`)
}

// More of one thing than there is to do anything for: it is never let go of.
function held_check(world: World, program: Program): void {
  if (program.gone) return
  // Each other program may wait to be told of something, as those of many agents do.
  const most = timers_max + 2 * (world.boards.size + world.browsers.length) +
    world.mac.programs.size
  for (const [words, count] of program.timers_waiting()) {
    if (count <= most) continue
    world.finding('nothing piles up', `timers pile up: ${words.replace(/\s+/g, ' ').slice(0, 80)}`,
      `${count} timers of one kind wait in ${program.name} while nothing goes on.`, words)
  }
  const open = program.fs.opened_count()
  if (open <= files_open_max) return
  world.finding('nothing piles up', `files stay open in ${program.name}`,
    `${open} files are open in ${program.name} while nothing goes on.`)
}
