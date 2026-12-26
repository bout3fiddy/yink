// What is gone leaves no files behind, and nothing is left half written: looked at once the board
// has run for longer than Yink keeps what is over.

import path from 'node:path'
import { database_rows } from '../outside/database'
import type { FileNode } from '../outside/files'
import { Program } from '../outside/program'
import { told } from './checks'
import { settled } from './run'
import type { World } from './world'

const day_ms = 24 * 3600_000
const days = 10
// The computer sleeps most of the time, and is used for a while every other day.
const nights = 2
const used_ms = 70 * 60_000
// With many agents and open pages the days take most of the work of a run. After so much of it they
// are left, and nothing is judged.
const jobs_max = 300_000
// What ends only now is left alone.
const young_ms = 2 * day_ms
// Boards, requests, pictures and the like, and members of a board.
const member = /m-[0-9a-f]{16}-\d+/g
// A name that is long because it is one letter over and over is no number.
const hex = '[0-9a-f]'
const id = new RegExp(`${hex}{8}-${hex}{4}-${hex}{4}-${hex}{4}-${hex}{12}|` +
  `(?!${hex}*(${hex})\\1{8})${hex}{16,}`, 'g')
const is_log = (file: string) => /\.log(\.\d+)?$|telemetry|\/logs\/|\.sqlite-(wal|shm)$/.test(file)
// One with a number of its own is made anew each time, so that nothing else takes its place.
const half_written = /\d[^/]*\.(tmp|partial|part|new)$|\d[^/]*[-.](tmp|partial)[-.][^/]*$/

type Kept = { readonly file: string; readonly node: FileNode; readonly ids: readonly string[] }

const ids_in = (text: string): string[] => [...new Set(text.match(id) ?? [])]

function text_of({ file, node }: Kept): string {
  const bytes = () => Buffer.from(node.bytes()).toString('latin1')
  if (node.database === null) return bytes()
  try {
    return JSON.stringify(database_rows(node, file))
  } catch {
    // One that was damaged has no rows to read.
    return bytes()
  }
}

// All that the board tells, but for the commands of agents that are shown: a file named in one may
// be long gone.
const view_read = async (world: World) =>
  JSON.stringify([...await told(world)]).replace(/\/[\w./-]*\/agents\/[\w.-]+/g, '')

// Everything Yink wrote for itself or for its agents.
function kept(world: World): Kept[] {
  const { mac, place } = world
  const own = [`${place.data}/`, `${mac.home}/tldraw-sync/`, mac.env.TMPDIR!]
  return [...mac.files.all()].filter(({ file, node }) =>
    node.kind === 'file' && !is_log(file) && own.some((folder) => file.startsWith(folder)))
    .map(({ file, node }) => ({ file, node, ids: ids_in(file) }))
}

// The files that something still there names: what the board tells, a program that runs, or
// another such file. Those without a number in their name are there for all. What an agent keeps
// says itself whose it is.
function named(world: World, files: readonly Kept[], view: string): Set<Kept> {
  const said = new Set(ids_in(view))
  const members = new Set(view.match(member) ?? [])
  for (const { options, gone } of world.mac.programs.values()) {
    if (!gone) for (const one of ids_in(options.argv.join(' '))) said.add(one)
  }
  const alive = new Set<Kept>()
  const of_member = (one: Kept) => one.node.size < 4096 &&
    (text_of(one).match(member) ?? []).some((name) => members.has(name))
  for (let more = true; more;) {
    more = false
    for (const one of files) {
      if (alive.has(one)) continue
      if (!one.ids.every((name) => said.has(name)) && !of_member(one)) continue
      alive.add(one)
      more = true
      for (const name of [...one.ids, ...ids_in(text_of(one))]) said.add(name)
    }
  }
  return alive
}

const kind_of = (world: World, file: string) => file
  .replace(world.place.data, 'data').replace(world.mac.env.TMPDIR!, 'tmp/')
  .replace(world.mac.home, '~').replace(id, '#').replace(/boards\/[^/]*\(/, 'boards/… (')
  .replace(/\d+/g, '#').replace(/tmp\/(yink|board)-([a-z]+)-[^/]+/, 'tmp/$1-$2-#')

// What is put away is over: the board still tells of all that such a file was named for, and it
// was there before the days in which nobody did anything.
function taken_check(
  world: World, had: readonly Kept[], files: readonly Kept[], view: string,
): void {
  // The folder of a board has its name, which may be another by now.
  const place = (file: string) => file.replace(/\/boards\/[^/]*\(/, '/boards/(')
  const there = new Set(files.map(({ file }) => place(file)))
  const said = new Set(ids_in(view))
  for (const { file, ids } of had) {
    // Pictures and copies made for a moment are kept for as long as there is room for them.
    if (ids.length === 0 || file.startsWith(world.mac.env.TMPDIR!)) continue
    if (there.has(place(file)) || !ids.every((name) => said.has(name))) continue
    world.finding('what was saved stays saved', `put away too early: ${kind_of(world, file)}`,
      `${kind_of(world, file)} is gone after ${days} days, and what it is for is not.`, file)
  }
}

// Whether the program that made it was ended before it could put it away.
const cut_short = ({ made_by }: FileNode) =>
  made_by instanceof Program && made_by.ending?.signal === 'SIGKILL'

export async function leftover_check(world: World): Promise<void> {
  if (!world.serving()) return
  for (const leave of world.leaves) await leave(true)
  await settled(world, 60_000)
  const had = kept(world)
  const were_alive = named(world, had, await view_read(world))
  const jobs = world.clock.jobs_count
  for (let day = 0; day < days; day += nights) {
    if (world.clock.jobs_count - jobs > jobs_max) {
      return world.note(`after ${day} days so much was done that the rest is left`)
    }
    world.mac.sleep(nights * day_ms - used_ms)
    await settled(world, nights * day_ms)
  }
  // Some of it is put away as the board starts, which it does with each update.
  world.server?.signal('SIGTERM')
  await settled(world, 20_000)
  world.board_start_again()
  await settled(world, used_ms)
  if (!world.serving()) return
  const view = await view_read(world)
  const files = kept(world)
  const alive = named(world, files, view)
  taken_check(world, [...were_alive], files, view)
  const now_ms = world.mac.date_ms()
  for (const one of files) {
    const { file, node } = one
    if (now_ms - node.ctime_ms < young_ms) continue
    // What a command hands on in a file is put away as the next one there is written.
    if (file.startsWith(`${world.mac.env.TMPDIR!}tldraw-sync/sessions/`) &&
      !files.some((next) => path.dirname(next.file) === path.dirname(file) &&
        now_ms - next.node.ctime_ms < young_ms)) continue
    const half = half_written.test(file)
    if (alive.has(one) && !half) continue
    world.finding('nothing stays behind',
      `${half ? 'half written' : 'left behind'}: ${kind_of(world, file)}${
        cut_short(node) ? ', by a program that was killed'
          : one.ids.some((name) => world.boards_ended_older.has(name))
            ? ', of a board that an earlier release deleted' : ''}`,
      `${kind_of(world, file)} is there still, ${days} days after ${
        half ? 'a program was stopped as it wrote it' : 'what it was for is gone'}.`,
      `${file}\n${node.size} bytes, changed ${Math.round((now_ms - node.ctime_ms) / 3600_000)
      } hours ago\n${text_of(one).slice(0, 300)}`)
  }
}
