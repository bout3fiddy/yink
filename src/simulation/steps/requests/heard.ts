// What a program on the computer heard of a recording (`agents/hearing.ts`) is what stands under it
// on the board: its words, once, and never those of another recording. Where nothing was heard,
// nothing stands there.

import { phrase_words, takes_named, type TakeView } from '../../../shared/take'
import { words_of_agents, words_taken } from '../../agents/acks'
import { hearings_of, sound_hash, type Hearing } from '../../agents/hearing'
import { ledger_of } from '../../agents/ledger'
import { waited } from '../../world/run'
import type { World } from '../../world/world'
import { chat_read, whiteboard, type Item } from '../agents/life'
import { boards_list } from '../boards'

type Voiced = Item & { voiced?: number; heard?: string }

// The program is given a minute, and what waits before it as long again.
const heard_ms_max = 5 * 60_000

const plain = (words: string) => words.replace(/\s+/gu, ' ').trim()

function not_heard(world: World, what: string, detail: string): void {
  world.finding('what you approved is what runs', `heard otherwise: ${what}`,
    'What stands under a recording is not what was heard of it.', detail)
}

const words_said = (all: readonly Hearing[]) => JSON.stringify(all.map(({ file, words }) =>
  [file.split('/').slice(-2).join('/'), words?.slice(0, 200)]))

function recording_check(world: World, board: string, item: Voiced, all: readonly Hearing[]) {
  const { id, heard } = item
  const sound = ledger_of(world).requests.find((one) => one.id === id)?.sound
  const own = all.filter((one) => one.file.includes(`/board-ear-${board}-`) &&
    (sound === undefined || one.sound === sound_hash(sound)))
  // An agent may say by itself what it heard, and says what it likes.
  const by_agent = [...words_of_agents(world, id)].some((words) => plain(words) === heard)
  if (heard !== undefined && !by_agent &&
    !own.some(({ words }) => words !== null && plain(words) === heard)) {
    const what = takes_named(item.text).length > 0 ? 'a recording sent with a take' : 'a recording'
    not_heard(world, what, `${id} on ${board}: ${heard.slice(0, 500)}\n${words_said(own)}`)
  }
  // What the agent was told of it, the person is told as well. A request that ended otherwise
  // takes no more words.
  const told = ledger_of(world).handed.find((one) => one.id === id &&
    one.raw?.transcript !== undefined)?.raw?.transcript
  if (told === undefined || heard !== undefined || item.state !== 'updated') return
  const lost = words_taken(world, id) ? '' : ', the board had not taken it from its listener'
  not_heard(world, `an agent was told more${lost}`, `${id} on ${board}, ${item.state}\nthe agent: ${
    String(told).slice(0, 500)}`)
}

const view_of = async (world: World, board: string, id: string): Promise<TakeView | null> => {
  const { ok, json } = await world.stage.ask(`${whiteboard}take/view?session=${board}&take=${id}`)
  return ok ? json as unknown as TakeView : null
}

const waits = (view: TakeView | null) =>
  view !== null && view.hearing && view.phrases.some(({ state }) => state === 'closed')

async function take_heard(
  world: World, board: string, item: Voiced, all: readonly Hearing[],
): Promise<void> {
  const views: TakeView[] = []
  for (const id of takes_named(item.text)) {
    let view = await view_of(world, board, id)
    let asks = false
    const settled = () => {
      if (asks || !waits(view)) return !waits(view)
      asks = true
      void view_of(world, board, id).then((now) => {
        view = now
        asks = false
      })
      return false
    }
    if (!(await waited(world, settled, heard_ms_max)) && view?.hearing === true) {
      not_heard(world, 'nobody hears a phrase', `${JSON.stringify(view).slice(0, 1500)}`)
    }
    if (view === null) return
    views.push(view)
  }
  for (const { id, phrases } of views) {
    for (const { n, text } of phrases) {
      const own = all.filter(({ file }) => file.includes(`/board-take-${board}-`) &&
        file.includes(`/phrase-${n}.`))
      const printed = own.some(({ words }) => phrase_words(words ?? '') === text)
      if (text === undefined || printed) continue
      not_heard(world, 'a phrase', `${id} ${n} on ${board}: ${text}\n${words_said(own)}`)
    }
  }
  const whole = views.flatMap(({ phrases }) => phrases.flatMap(({ text }) => text ?? [])).join(' ')
  if (item.heard === undefined || item.heard === whole) return
  not_heard(world, 'talk along with drawing', `${item.id} on ${board}: ${item.heard}\n${whole}`)
}

export async function heard_check(world: World): Promise<void> {
  const all = hearings_of(world)
  if (all.length === 0) return
  const { sessions } = await boards_list(world.stage)
  for (const { id: board } of sessions) {
    const items = (await chat_read(world.stage, board))?.items as Voiced[] | undefined ?? []
    for (const item of items) {
      const asked = ledger_of(world).requests.find(({ id }) => id === item.id)
      if ((asked?.sent_ms ?? 0) < world.older_until_ms) continue
      if (item.voiced !== undefined) recording_check(world, board, item, all)
      else if (takes_named(item.text).length > 0) await take_heard(world, board, item, all)
    }
  }
}
