// What came with a request reaches the agent whole: the words, and every picture, recording, video
// and chosen shape just as it was sent, and nothing that was not. The same for a board's notes that
// were made shorter: they are what an AI program gave, and those of before are kept.

import { createHash } from 'node:crypto'
import { ledger_of, type Handed, type Request, type Take } from '../../agents/ledger'
import { uuid_v7 } from '../../agents/commands_canvas'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { takes_text } from '../../../shared/take'
import { boards_list, yours } from '../boards'
import { takes_kept, takes_of } from '../requests/takes'
import { chat_read, clock_wrong, free, request_noted, whiteboard } from './life'

type File = { bytes?: number; sha256?: string } | undefined
type Raw = {
  session?: string; crop?: File; crops?: File[]; voice?: File; video?: File
  selected_shapes?: { id: string }[]
}

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const files_of = (...files: readonly File[]) =>
  files.flatMap((one) => one === undefined ? [] : [`${one.bytes} ${one.sha256}`]).join(', ')
const sent_of = (...sent: readonly (Uint8Array | undefined)[]) =>
  files_of(...sent.map((bytes) => bytes && { bytes: bytes.length, sha256: hash(bytes) }))

// What of a request is not what the agent was handed. Null when all of it is.
function handed_wrong({ raw, text, whole }: Handed, sent: Request): string | null {
  const { pictures = [], sound, video, film, mark, take } = sent
  const shapes = (sent.shapes ?? []) as { id: string }[]
  // What was said in a recording may stand in the place of words.
  if (mark !== null && sound === undefined && !text.includes(mark.word)) return 'words'
  if (take !== undefined && !text.includes(take.id)) return 'talk along with drawing'
  const { session = sent.board, crop, crops = [], ...got } = (raw ?? {}) as Raw
  if (session !== sent.board) return 'board'
  if (files_of(crop, ...crops) !== sent_of(...pictures)) return 'pictures'
  if (files_of(got.voice) !== sent_of(sound)) return 'recording'
  if (files_of(got.video) !== (film === undefined ? sent_of(video) : files_of(film))) return 'video'
  const held = got.selected_shapes ?? []
  if (sent.chosen === undefined ? !Bun.deepEquals(held, shapes)
    : !Bun.deepEquals(held.map(({ id }) => id).sort(), [...sent.chosen].sort())) {
    return 'chosen shapes'
  }
  // Of a great many shapes the words tell the first, and say so. While something is wrong a host
  // may hand the request over without them.
  const phrases = (take?.phrases ?? []).map((ids) => ids.join(', '))
  const named = [...shapes.map(({ id }) => id), ...phrases]
  if ((whole || /pre-hydrated/i.test(text)) && !text.includes('truncated') &&
    !named.every((one) => text.includes(one))) return 'shapes that are meant'
  return null
}

export function carried_check(world: World): void {
  const ledger = ledger_of(world)
  const sent = new Map(ledger.requests.flatMap((one) => one.id === null ? [] : [[one.id, one]]))
  for (const handed of ledger.handed) {
    const request = sent.get(handed.id)
    const wrong = request === undefined ? null : handed_wrong(handed, request)
    if (wrong === null) continue
    world.finding('what you approved is what runs', `handed to an agent otherwise: ${wrong}`,
      `An agent was not handed the ${wrong} of a request as the person sent it.`,
      `${handed.id} to ${handed.program.name}\n${handed.text.slice(0, 1500)}\n${
        JSON.stringify(handed.raw)?.slice(0, 1500)}`)
  }
}

const first_of = (text: string, line: RegExp) => line.exec(text)?.[0]

// Notes made shorter keep the title and what the board is about, and are what the program gave.
export function shortened_check(world: World): void {
  const { shortened } = ledger_of(world)
  const { mac, place } = world
  const { files } = mac
  const read = (file: string) => files.text(file)?.trim() ?? null
  for (const { file, node: { mtime_ms } } of files.all()) {
    if (!file.endsWith('/AGENTS.before-tidy.md') || file.startsWith(place.data)) continue
    const [now, before] = [read(file.replace('.before-tidy', '')), read(file)]
    // Somebody may have written there since.
    const mine = shortened.filter((one) => one.before.trim() === before)
    const gave = mine.find(({ said }) =>
      now === '' ? said.trim() === '' : now !== null && said.includes(now))
    const about = `${file}\nbefore ${JSON.stringify(before)}\nnow ${JSON.stringify(now)}`
    if (mine.length === 0) {
      const cut = world.since(world.clock.elapsed_ms() - (mac.date_ms() - mtime_ms))
      world.finding('what was saved stays saved', `notes kept that were not there${cut}`,
        'What is kept of a board’s notes from before they were made shorter is not what they were.',
        about)
    }
    if (gave === undefined || now === null || before === null) continue
    if (now.length < before.length && now !== '' &&
      [/^# .+$/m, /^About:.*\S.*$/im].every((line) =>
        first_of(before, line) === first_of(now, line))) continue
    world.finding('what was saved stays saved', 'notes made shorter lose what they are about',
      'Notes of a board that were made shorter lost their title or what the board is about.', about)
  }
}

const take_sent: Step = {
  name: 'talk along with drawing is sent to the agents', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const boards = new Set((await boards_list(browser)).sessions.map(({ id }) => id))
    const all = takes_of(world).filter(({ board, discarded, phrases }) =>
      boards.has(board) && !discarded && phrases.length > 0)
    if (all.length === 0) return
    const { board } = pick(prng, all)
    if (world.calm && free(world, await chat_read(browser, board)).length === 0) return
    const take = pick(prng, all.filter((one) => one.board === board).slice(-takes_kept))
    await take_tell(world, prng, browser, take)
  },
}

export async function take_tell(
  world: World, prng: Prng, browser: Browser, take: Take & { board: string },
): Promise<void> {
  const { board } = take
  const mark = prng.chance(0.5) ? world.mark('request', browser.person, board) : null
  const text = takes_text([take.id], mark === null ? '' : world.words(prng, mark, 500))
  const request_id = uuid_v7(prng, browser.computer.date_ms())
  const told = request_noted(world, { board, request_id, mark, take })
  const answer = await browser.ask(`${whiteboard}event/v2?session=${board}`,
    { json: { kind: 'sketch_notify', request_id, include_sketch: false, text } })
  told(answer)
  world.note(`the take ${take.id} to the agents of ${board}: ${answer.status}`)
  if (!clock_wrong(world, browser, answer)) {
    world.works('send talk along with drawing to an agent', answer)
  }
}

export const carried_steps: readonly Step[] = [take_sent]
