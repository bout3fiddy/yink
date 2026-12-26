// What the person chooses for all of Yink: their words to every agent, what each agent may do by
// itself, where recordings become words; and the words of each board to its agents.

import { permissions_modes } from '../../../server/agents_config'
import { pick } from '../../outside/chance'
import type { FileNode } from '../../outside/files'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { Json } from '../../world/effects'
import { unsure, type SlotRead } from '../../world/slots'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { read_once, type Asked, type Left, type Rule } from './watch'

const path_settings = '/api/settings'
const path_prompt = '/api/settings/prompt'
const path_agent = '/api/settings/agent'
const path_keep = '/api/settings/voice-keep'
const path_voice = '/api/settings/voice'
const path_board_prompt = '/api/board/prompt'
const words_max = 8000

type Settings = {
  prompt: string; agents: { name: string; permissions: string }[]
  voice: { hear: string | null; keep: boolean }
}

const from_settings = (read: (settings: Settings, name: string) => unknown): SlotRead =>
  async (world, name) => {
    const settings = await read_once(world, path_settings) as Settings | null
    return settings?.agents === undefined ? unsure : read(settings, name)
  }

const words = (text: unknown) => typeof text === 'string' ? text.trim() : unsure
const agent_place = 'what may be done by the agent '
const board_place = 'words to the agents of board '

// How long Yink takes to write two small files one after the other.
const written_together_ms = 100

const board_words: SlotRead = async (world, name) => {
  const board = name.slice(board_place.length)
  const answer = await world.stage.ask(`${path_board_prompt}?session=${board}`)
  return answer.ok ? words_condensed(world, board) ?? answer.json?.text : unsure
}

// Made when an agent first works on a board.
function board_folders({ mac: { files, home } }: World): Iterable<[string, FileNode]> {
  try {
    return files.find(`${home}/tldraw-sync/boards`, 0, 'stat').node?.entries ?? []
  } catch {
    return []
  }
}

// Words grown long are condensed by an agent while nothing is asked of it. Those of before are kept
// in a file beside them (src/cli/agents_tidy.ts), until the person writes others.
function words_condensed(world: World, board: string): string | null {
  for (const [folder, { entries }] of board_folders(world)) {
    if (!folder.endsWith(`(${board})`)) continue
    const [now, before] = [entries?.get('AGENTS.md'), entries?.get('AGENTS.before-tidy.md')]
    if (now === undefined || before === undefined) return null
    if (Math.abs(now.mtime_ms - before.mtime_ms) > written_together_ms) return null
    return new TextDecoder().decode(before.bytes()).trim()
  }
  return null
}

// Written into the file itself, as an agent does.
export function board_words_written(world: World, board: string, text: string): void {
  // What is written while something else stands in the place of the folder is not kept.
  if (world.slots.away) return
  world.slots.write(board_place + board, board_words, text.trim())({ status: 200 })
}

function board_sets(_: World, { json, url }: Asked): Left[] {
  const board = url.searchParams.get('session')
  if (board === null) return []
  return [{ name: board_place + board, value: words(json.text), read: board_words, board }]
}

const one = (name: string, read: SlotRead, value: (json: Json) => unknown): Rule['sets'] =>
  (_, { json }) => value(json) === undefined ? [] : [{ name, value: value(json), read }]

export const settings_rules: readonly Rule[] = [
  { path: path_prompt, sets: one('words to all agents',
    from_settings(({ prompt }) => prompt), ({ text }) => words(text)) },
  { path: path_keep, sets: one('whether recordings are kept',
    from_settings(({ voice }) => voice.keep), ({ keep }) => keep) },
  { path: path_voice, sets: one('where recordings become words',
    from_settings(({ voice }) => voice.hear), ({ hear }) => hear) },
  { path: path_agent, sets: (_, { json }) => typeof json.name !== 'string' ? [] : [{
    name: `${agent_place}${json.name}`, value: json.permissions,
    read: from_settings(({ agents }, name) =>
      agents.find((agent) => name === agent_place + agent.name)?.permissions ?? unsure),
  }] },
  { path: path_board_prompt, sets: board_sets },
]

// Settings are changed on a paired device; any other page only reads them.
export function changer(world: World, prng: Prng): Browser | null {
  if (!world.calm && prng.chance(0.15)) return yours(world, prng)
  const there = [...world.paired].filter(({ program }) => !program.gone)
  return there.length === 0 ? null : pick(prng, there)
}

const lines = (world: World, prng: Prng, kind: string, board: string | null) =>
  Array.from({ length: prng.between(1, 4) }, () =>
    world.words(prng, world.mark(kind, world.you, board), 1500)).join('\n').slice(0, words_max)

const words_for_all: Step = {
  name: 'words to every agent are written', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = changer(world, prng)
    if (browser === null) return
    await browser.ask(path_settings)
    const text = prng.chance(0.15) ? '' : lines(world, prng, 'words to agents', null)
    const answer = await browser.ask(path_prompt, { json: { text } })
    world.note(`words to every agent: ${answer.status}`)
    world.works('write words to every agent', answer)
  },
}

const agent_allowed: Step = {
  name: 'what an agent may do by itself is chosen', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = changer(world, prng)
    if (browser === null) return
    const { json } = await browser.ask(path_settings)
    const agents = (json as Settings | null)?.agents ?? []
    if (agents.length === 0) return
    const { name } = pick(prng, agents)
    const permissions = pick(prng, permissions_modes)
    const answer = await browser.ask(path_agent, { json: { name, permissions } })
    world.note(`${name} may ${permissions}: ${answer.status}`)
    world.works('choose what an agent may do', answer)
  },
}

const recordings_chosen: Step = {
  name: 'what becomes of recordings is chosen', weight: 1, calm: true,
  run: async (world, prng) => {
    const browser = changer(world, prng)
    if (browser === null) return
    if (prng.chance(0.5)) {
      const kept = await browser.ask(path_keep, { json: { keep: prng.chance(0.5) } })
      return world.works('choose whether recordings are kept', kept)
    }
    if (prng.chance(0.4)) {
      const here = await browser.ask(path_voice, { json: { hear: 'here' } })
      return world.works('have recordings heard on the computer', here)
    }
    // A key goes over the network only where nobody else hears it.
    const key = `sk-${Array.from({ length: 4 }, () =>
      prng.below(2 ** 32).toString(36).padStart(7, '0')).join('')}`
    world.secret(key, 'key of a voice service', world.you)
    const hear = pick(prng, ['openai', 'groq'])
    const answer = await browser.ask(path_voice, { json: { hear, key } })
    world.note(`recordings are heard by ${hear}: ${answer.status} ${answer.json?.code ?? ''}`)
    if (answer.json?.code !== 'key_in_clear') world.works('have a service hear recordings', answer)
  },
}

// The page says what it had read, and is refused when an agent changed the words meanwhile.
const board_worded: Step = {
  name: 'words to the agents of a board are written', weight: 2.5, calm: true,
  run: async (world, prng) => {
    const browser = changer(world, prng)
    if (browser === null) return
    const { sessions } = await boards_list(browser)
    if (sessions.length === 0) return
    const { id } = pick(prng, sessions)
    const path = `${path_board_prompt}?session=${id}`
    const { json } = await browser.ask(path)
    const base = json?.text as string | undefined
    if (base === undefined) return
    const more = lines(world, prng, 'words to agents', id)
    const text = prng.chance(0.5) ? `${base}\n${more}`.slice(0, words_max)
      : prng.chance(0.2) ? '' : more
    const answer = await browser.ask(path, { json: { text, base } })
    world.note(`words to the agents of ${id}: ${answer.status} ${answer.json?.code ?? ''}`)
    world.works('write words to the agents of a board', answer)
  },
}

export const settings_steps: readonly Step[] = [
  words_for_all, agent_allowed, recordings_chosen, board_worded,
]
