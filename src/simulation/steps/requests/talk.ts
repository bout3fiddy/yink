// What people send from the drawing to the agents, besides plain words: chosen shapes, a video, a
// recording that is sent while it is made, talk along with drawing; and what guests suggest,
// which goes to the agents only as the person approved it.

import { document_hash } from '../../../shared/document_hash'
import { selection_count_max } from '../../../shared/chat_selection'
// The commands of agents name each other: the list of all of them is read first.
import '../../agents/commands'
import { uuid_v7 } from '../../agents/commands_canvas'
import { ledger_of } from '../../agents/ledger'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import {
  agent_start, board_some, chat_read, clock_wrong, request_noted, staffed, whiteboard,
} from '../agents/life'
import { boards_list, yours } from '../boards'
import { guest_comes, guests_in } from '../people'
import { pen_ready, pens_of } from './drawing'

const path_multiplayer = '/api/multiplayer/'
const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
const mp4 = Buffer.from('\0\0\0\x18ftypisom\0\0\0\0isomiso2')

// Bytes that begin as a recording or a video of this kind does.
export function media(prng: Prng, start: Buffer, length: number): Buffer {
  const bytes = Buffer.alloc(Math.max(length, start.length), prng.below(256))
  start.copy(bytes)
  return bytes
}

// A piece of a recording, with what the person says in it: the program that turns recordings into
// words finds it there (`agents/hearing.ts`).
export function spoken(
  world: World, prng: Prng, { person }: Browser, board: string,
  { first, most }: { first: boolean; most: number },
): Buffer {
  const { word } = world.mark('spoken', person, board)
  const said = prng.chance(0.85) ? Buffer.from(` ${word} `) : Buffer.alloc(0)
  const sound = media(prng, first ? webm : Buffer.alloc(0), prng.between(12, most))
  return Buffer.concat([sound, said])
}

const listening = async (browser: Browser, board: string) =>
  ((await chat_read(browser, board))?.listening ?? []).length > 0

// Where the person looks as they send it: the page of that board, or another board, from which its
// chat is open too.
async function looking_at(world: World, prng: Prng, browser: Browser, board: string) {
  const pages = (at: string) => pens_of(world).there().find((pen) => pen.board === at)?.shown
  const page = prng.chance(0.6) ? pages(board) : null
  if (prng.chance(0.7)) return page == null ? {} : { page }
  const others = (await boards_list(browser)).sessions.filter(({ id }) => id !== board)
  if (others.length === 0) return {}
  const viewing_board = pick(prng, others).id
  const viewing_page = pages(viewing_board)
  return { viewing_board, ...(viewing_page != null && { viewing_page }) }
}

const selection_sent: Step = {
  name: 'chosen shapes are sent to the agents', weight: 3, calm: true,
  run: async (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null || pen.guest !== null) return
    const { board, browser } = pen
    if (world.calm && !(await listening(browser, board))) return
    const shapes = [...pen.records().values()].filter(({ typeName }) => typeName === 'shape')
    if (shapes.length === 0) return
    const from = prng.below(shapes.length)
    const most = world.calm ? 2 : selection_count_max
    const chosen = shapes.slice(from, from + prng.between(1, most))
    const request_id = uuid_v7(prng, browser.computer.date_ms())
    const mark = prng.chance(0.7) ? world.mark('request', browser.person, board) : null
    const text = mark === null ? undefined : world.words(prng, mark, 500)
    const at = await looking_at(world, prng, browser, board)
    const told = request_noted(world, { board, request_id, mark, shapes: chosen })
    const answer = await browser.ask(`${whiteboard}event/v2?session=${board}`, { json: {
      kind: 'sketch_notify', request_id, include_sketch: false, ...(text && { text }), ...at,
      selection: { session: board, ids: chosen.map(({ id }) => id), hash: document_hash(chosen) },
    } })
    told(answer)
    world.note(`${chosen.length} shapes to the agents of ${board}: ${answer.status} ${
      answer.json?.id ?? answer.json?.code ?? ''}`)
    if (answer.status !== 413 && !clock_wrong(world, browser, answer)) {
      world.works('send chosen shapes to an agent', answer)
    }
  },
}

// A video goes ahead of the words it is sent with. Undefined when the board did not take it.
export async function video_ahead(world: World, prng: Prng, browser: Browser, board: string) {
  const [type, start] = pick(prng, [['video/mp4', mp4], ['video/webm', webm]] as const)
  const body = media(prng, start, prng.between(12, 5000))
  const sent = await browser.ask(`${whiteboard}video?session=${board}`,
    { method: 'POST', body, headers: { 'content-type': type } })
  world.works('send a video ahead of its message', sent)
  const video = sent.json?.video as { type: string; bytes: number; sha256: string } | undefined
  return { body, video }
}

const video_sent: Step = {
  name: 'a video is sent to the agents', weight: 2, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null || (world.calm && !(await listening(browser, board)))) return
    const { body, video } = await video_ahead(world, prng, browser, board)
    if (video === undefined) return
    const request_id = uuid_v7(prng, browser.computer.date_ms())
    const at = await looking_at(world, prng, browser, board)
    const told = request_noted(world, { board, request_id, mark: null, video: body })
    const answer = await browser.ask(`${whiteboard}event/v2?session=${board}`, { json: {
      kind: 'sketch_notify', request_id, include_sketch: false, ...at,
      video: { session: board, ...video },
    } })
    told(answer)
    world.note(`a video to the agents of ${board}: ${answer.status} ${answer.json?.code ?? ''}`)
    if (!clock_wrong(world, browser, answer)) world.works('send a video to an agent', answer)
  },
}

// A recording goes to the computer piece by piece while it is made, and then whole.
const early_sent: Step = {
  name: 'a recording is sent while it is made', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null || (world.calm && !(await listening(browser, board)))) return
    await recording_sent(world, prng, browser, board)
  },
}

export async function recording_sent(
  world: World, prng: Prng, browser: Browser, board: string,
): Promise<void> {
  const draft = uuid_v7(prng, browser.computer.date_ms())
  const parts = Array.from({ length: prng.between(1, 4) }, (_, n) =>
    spoken(world, prng, browser, board, { first: n === 0, most: 2000 }))
  for (const [n, part] of parts.entries()) {
    const kept = await browser.ask(`${whiteboard}voice/early?session=${board}`,
      { json: { draft, n, audio: part.toString('base64') } })
    world.works('send a piece of a recording', kept)
    if (!kept.ok) break
    await settled(world, 1000)
  }
  const request_id = uuid_v7(prng, browser.computer.date_ms())
  const sound = Buffer.concat(parts)
  const at = await looking_at(world, prng, browser, board)
  const told = request_noted(world, { board, request_id, mark: null, sound })
  const answer = await browser.ask(`${whiteboard}event/voice?session=${board}`, { json: {
    kind: 'sketch_notify', request_id, include_sketch: false, ...at,
    voice: { session: board, type: 'audio/webm', seconds: parts.length, early: draft,
      audio: sound.toString('base64') },
  } })
  told(answer)
  if (clock_wrong(world, browser, answer)) return
  world.works('send a recording that was sent in pieces', answer)
}

const guest_suggests: Step = {
  name: 'a guest suggests something to the agents', weight: 3, calm: true,
  run: async (world, prng) => {
    if (guests_in(world).length === 0 && prng.chance(0.6)) await guest_comes.run(world, prng)
    const guests = guests_in(world)
    if (guests.length === 0) return
    const guest = pick(prng, guests)
    const board = guest.person.rights.at(-1)?.board
    if (board === undefined || board === null) return
    // The page of one who was not told that they are let in shows them the door.
    if (world.calm && !world.guest_ids.has(guest)) return
    const pen = pens_of(world).there().find((one) => one.browser === guest && one.board === board)
    const own = [...pen?.records().values() ?? []].filter(({ typeName, meta }) =>
      typeName === 'shape' && (meta as { guest?: { id: string } })?.guest?.id === pen?.guest?.id)
    const some = prng.chance(0.4) && pen?.settled ? own.slice(0, prng.below(5)) : []
    const mark = world.mark('guest suggestion', guest.person, board)
    const answer = await guest.ask(`${path_multiplayer}draft?session=${board}`, { json: {
      text: world.words(prng, mark, 1000), shape_ids: some.map(({ id }) => id),
    } })
    world.note(`${guest.person.name} suggests: ${answer.status} ${answer.json?.code ?? ''}`)
    if (answer.json?.code !== 'drafts_full') world.works('suggest something as a guest', answer)
    const draft = answer.json?.draft as { id: string } | undefined
    if (draft === undefined) return
    if (prng.chance(0.85)) {
      // The person's page says that it is there.
      if (prng.chance(0.7)) await decided(world, prng, board)
      return
    }
    const taken_back = await guest.ask(`${path_multiplayer}draft/cancel?session=${board}`,
      { json: { draft_id: draft.id } })
    world.works('take a suggestion back', taken_back)
  },
}

type Draft = { id: string; bundle_hash: string; state?: string; text: string }
// By draft: the words the person approved, the event it became, and all they were told of it.
type Approved = { board: string; text: string; event: string | null; shown: string }
const approved_known = new WeakMap<World, Map<string, Approved>>()
const approved_of = (world: World): Map<string, Approved> => {
  const known = approved_known.get(world) ?? new Map<string, Approved>()
  approved_known.set(world, known)
  return known
}

async function decided(world: World, prng: Prng, board: string): Promise<void> {
  const browser = yours(world, prng)
  const { json } = await browser.ask(`${path_multiplayer}chat?session=${board}`)
  const waiting = ((json?.drafts ?? []) as Draft[]).filter(({ state }) => state === 'pending')
  if (waiting.length === 0) return
  const draft = pick(prng, waiting)
  const { id, bundle_hash, text } = draft
  // With nobody there to do it, the page offers to start an agent first.
  if (!(await listening(browser, board)) && prng.chance(0.7)) {
    await agent_start(world, prng, browser, board)
    await staffed(world, browser, board)
  }
  const accept = prng.chance(0.8) && (!world.calm || await listening(browser, board))
  const edited = prng.chance(0.3)
    ? world.words(prng, world.mark('request', world.you, board), 500) : undefined
  const decide = (by: Browser) => by.ask(`${path_multiplayer}draft/decide?session=${board}`,
    { json: { draft_id: id, bundle_hash, action: accept ? 'accept' : 'dismiss',
      ...(edited !== undefined && accept && { edited_text: edited }) } })
  // Pressed on two devices at once, or again as no answer came.
  const answers = await Promise.all(Array.from({ length: prng.chance(0.3) ? 2 : 1 }, (_, n) =>
    decide(n === 0 ? browser : yours(world, prng))))
  world.note(`a suggestion on ${board} is ${accept ? 'accepted' : 'dismissed'}: ${
    answers.map(({ status, json: told }) => `${status} ${told?.code ?? ''}`).join(', ')}`)
  // The second is told that it is settled.
  world.works('decide on a suggestion', answers.find(({ ok }) => ok) ?? answers[0]!)
  const events = new Set(answers.flatMap(({ ok, json: told }) =>
    ok && typeof told?.event_id === 'string' ? [told.event_id] : []))
  if (events.size > 1) {
    world.finding('done once, in order', 'a suggestion became two requests',
      'A guest’s suggestion that was accepted once went to the agents twice.', [...events].join())
  }
  const [event] = events
  if (event !== undefined) approved_note(world, board, draft, event, edited ?? text)
}

function approved_note(world: World, board: string, draft: Draft, event: string, text: string) {
  approved_of(world).set(draft.id,
    { board, text: text.trim(), event, shown: JSON.stringify(draft) })
}

// The person agrees to one suggestion as it stands. Whether it went to the agents.
export async function agreed(world: World, by: Browser, board: string, id: string) {
  const { json } = await by.ask(`${path_multiplayer}chat?session=${board}`)
  const draft = ((json?.drafts ?? []) as Draft[]).find((one) => one.id === id)
  if (draft === undefined || draft.state !== 'pending') return false
  const { ok, json: told } = await by.ask(`${path_multiplayer}draft/decide?session=${board}`,
    { json: { draft_id: id, bundle_hash: draft.bundle_hash, action: 'accept' } })
  const event = told?.event_id
  if (ok && typeof event === 'string') approved_note(world, board, draft, event, draft.text)
  return ok
}

const suggestion_decided: Step = {
  name: 'what a guest suggests is decided', weight: 5, calm: true,
  run: async (world, prng) => {
    const boards = [...new Set(guests_in(world).map(({ person }) => person.rights.at(-1)?.board))]
    const board = boards.length === 0 ? null : pick(prng, boards)
    if (typeof board !== 'string') return
    await decided(world, prng, board)
  },
}

// What was approved is what the agents are asked, word for word.
export async function approved_check(world: World): Promise<void> {
  const { sessions } = await boards_list(world.stage)
  for (const { id: board } of sessions) {
    const here = [...approved_of(world).values()].filter((one) => one.board === board)
    const items = here.length === 0 ? [] : (await chat_read(world.stage, board))?.items ?? []
    for (const { event, text } of here) {
      const item = items.find(({ id }) => id === event)
      if (item === undefined || item.text === null) continue
      world.comparison('guest approval')
      if (item.text.trim().endsWith(text)) continue
      world.finding('what you approved is what runs', 'a suggestion with other words',
        'The agents were asked something else than what the person accepted.',
        `${event} on ${board}\naccepted ${JSON.stringify(text)}\nasked ${
          JSON.stringify(item.text)}`)
    }
  }
  unseen_check(world)
}

// Whatever of a guest's an agent was handed with it, the person had been told before they agreed,
// to this or to one before it: words in the address of a link or in a name as well as those that
// are read.
export function unseen_check(world: World): void {
  const approved = new Map([...approved_of(world).values()].map((one) => [one.event, one]))
  const shown_all = [...approved.values()].map(({ shown }) => shown).join('\n')
  for (const { id, text, raw } of ledger_of(world).handed) {
    const known = approved.get(id)
    if (known === undefined) continue
    const all = `${text}\n${JSON.stringify(raw)}`
    for (const { word, author, kind } of world.marks.in(all)) {
      if (author.kind !== 'guest' || shown_all.includes(word)) continue
      const at = all.indexOf(word)
      world.finding('what you approved is what runs', `words of a guest unseen: ${kind}`,
        'An agent was handed words of a guest that the person was not shown when they agreed.',
        `${word} by ${author.name} in ${all.slice(Math.max(0, at - 200), at + 60)}\nshown: ${
          known.shown.slice(0, 1000)}`)
    }
  }
}

export const talk_steps: readonly Step[] = [
  selection_sent, video_sent, early_sent, guest_suggests, suggestion_decided,
]
