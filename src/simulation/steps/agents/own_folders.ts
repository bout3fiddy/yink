// Each folder that Yink's programs use outside of its private data, and each above it, is in turn a
// link to a folder of the person's (agents/own_folders.ts). Then those who used it do the same
// again: the commands are given once more, and the board is asked what it tells of its boards.

import path from 'node:path'
import { command_start } from '../../agents/command_checks'
import { given_before, given_kinds, type Gave } from '../../agents/commands_given'
import { folders_used, Linked, root_of } from '../../agents/own_folders'
import { shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { command_anew } from './command_limits'
import { all_rests, awake, ended } from './terminal'

const places_max = 14
const commands_max = 3
const board_id = /[0-9a-f]{16}/

// A place without what is of one time only.
const kind_of = (world: World, place: string): string =>
  place.replace(`${world.mac.env.TMPDIR!}`, 'tmp/').replace(`${world.mac.home}/`, '')
    .replace(/[^/]*\(([0-9a-f]{16})\)/g, '#').replace(/[0-9a-f-]{12,}|\d+/g, '#')

// Those folders and all above them, one of each kind.
function places_of(world: World, prng: Prng): Map<string, string> {
  const kinds = new Map<string, string>()
  for (const folder of shuffled(prng, [...folders_used(world).keys()])) {
    const root = root_of(world, `${folder}/`)
    for (let at = folder; root !== null && at.length > root.length; at = path.dirname(at)) {
      kinds.set(kind_of(world, at), at)
    }
  }
  return kinds
}

// The commands that used what is in a place, one of each kind, the last first.
function users_of(world: World, place: string): Gave[] {
  const pids = new Set([...folders_used(world)].flatMap(([folder, { by }]) =>
    folder === place || folder.startsWith(`${place}/`) ? [...by] : []))
  const used = new Set(given_before(world).filter(({ pid }) => pids.has(pid)))
  return given_kinds(world, (gave) => used.has(gave) && !gave.made.odd &&
    !/^(stop|start|install|update|pair)$/.test(gave.made.name)).reverse().slice(0, commands_max)
}

async function again(world: World, prng: Prng, place: string): Promise<Map<string, string>> {
  const said = new Map<string, string>()
  for (const { made, by, cwd, env } of users_of(world, place)) {
    const { args, kept } = command_anew(world, prng, made)
    const child = command_start({ world, by, cwd, env }, { args, input: made.input })
    await ended(world, child)
    if (child.ending!.code === 0) kept()
    said.set(`yink ${made.name}`, `${child.printed.out}\n${child.printed.err}`)
  }
  const asked = ['/api/latest', '/api/sessions']
  const [board] = board_id.exec(place) ?? []
  if (board !== undefined) {
    asked.push(`/api/board/prompt?session=${board}`, `/api/whiteboard/chat?session=${board}`)
  }
  for (const address of asked) {
    said.set(address.replace(/\?.*/, ''), (await world.stage.ask(address)).text)
  }
  await settled(world, 300)
  if (board !== undefined && world.boards.has(board)) await all_rests(world, prng, board)
  return said
}

// What was above it when it was used may be gone since, or be a file.
function is_folder({ mac: { files } }: World, place: string): boolean {
  try {
    return files.find_quietly(place, 0, 'look', false)?.node?.kind === 'folder'
  } catch {
    return false
  }
}

async function own_folders(world: World, prng: Prng): Promise<void> {
  // Otherwise others put something there meanwhile, that is gone when the folder is back.
  if (!world.calm) return
  await awake(world)
  if (!world.serving()) return
  const places = shuffled(prng, [...places_of(world, prng)]).slice(0, places_max)
  for (const [kind, place] of places) {
    if (!is_folder(world, place)) continue
    const linked = new Linked(world, place)
    const said = await again(world, prng, place)
    const users = [...said.keys()].filter((one) => one.startsWith('yink ')).join(', ')
    const done = linked.ends()
    if (done !== null) {
      world.finding('nobody changes what is not theirs', `behind a link, ${done.how}: ${kind}`,
        `Where ${kind} is a link to a folder of the person’s, a file there is ${done.how}.`,
        `${done.file}\nafter ${users}`)
    }
    for (const [who, text] of said) {
      const file = linked.told_in(text)
      if (file === null) continue
      world.finding('nobody sees what is not theirs', `behind a link, told: ${kind} by ${who}`,
        `${who} tells what is in a folder of the person’s that ${kind} is a link to.`,
        `${file}\n${text.slice(0, 1000)}`)
    }
  }
  world.note(`links in ${places.length} places: ${places.map(([kind]) => kind).join(', ')}`)
}

export const own_folder_steps: readonly Step[] = [
  { name: 'folders of Yink’s are links to others', weight: 2, calm: 2, much: true,
    run: own_folders },
]
