import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { uuid_v7 } from '../../agents/commands_canvas'
import { ledger_of, type Request } from '../../agents/ledger'
import { png } from '../../agents/picture'
import { picture_name } from '../../../shared/gifs'
import { untroubled } from '../../agents/untroubled'
import type { Answer, Browser } from '../../world/browser'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { deaf, hears_gone, names_nobody, request_cause } from './causes'
import { about_some, panel_check } from './panels'
import { handed_unsure } from './receivers'

export const whiteboard = '/api/whiteboard/'
export type Chat = {
  items?: Item[] | null
  messages?: { text: string }[]
  asked?: Asked[]
  members?: { id: string; label: string; chat?: string }[]
  listening?: string[]
  sleeping?: string[]
  startable?: string[]
  starting?: string
  thinking?: Record<string, { efforts: string[] }>
}
type Question = { key: string; choices: string[]; chosen?: number; detail?: string }
type Asked = {
  id: string; state: string; by: string; to: string; text: string | null; question?: Question
}
export type Item = {
  id: string; request_id: string | null; state: string; text: string | null; reply: string | null
  created_at_ms: number; stopped?: true; status: string | null
  claim?: { id: string; label: string }; workflow?: { id: string }
  question?: Question
}
type Asking = { id: string; state: string; question?: Question }

export const there = (chat: Chat | null): string[] =>
  [...chat?.listening ?? [], ...chat?.sleeping ?? []]

export function free(world: World, chat: Chat | null): string[] {
  const ledger = ledger_of(world)
  const for_runs = new Set([...ledger.agents.values()].filter(({ hosts }) =>
    [...hosts].some(({ options }) => options.argv.includes('--take'))).map((one) =>
    ledger.member(one)))
  const busy = (chat?.members ?? []).filter(({ id }) => for_runs.has(id)).map(({ label }) => label)
  return there(chat).filter((label) => !busy.includes(label))
}

export async function board_some(world: World, prng: Prng, browser: Browser) {
  const { sessions } = await boards_list(browser)
  const all = sessions.map(({ id }) => id).filter((id) => id !== 'default')
  if (all.length === 0) return null
  const staffed = all.filter((id) =>
    [...ledger_of(world).agents.values()].some((one) => one.board === id && one.ended_ms === null))
  return pick(prng, staffed.length > 0 && prng.chance(0.85) ? staffed : all)
}

export async function chat_read(browser: Browser, board: string): Promise<Chat | null> {
  const { ok, json } = await browser.ask(`${whiteboard}chat?session=${board}`)
  return ok || json?.code === 'not_linked' ? json as Chat | null : null
}

export function request_noted(
  world: World,
  request: Omit<Request, 'id' | 'outcome' | 'stopped' | 'sent_ms'>,
): (answer: Pick<Answer, 'status' | 'ok' | 'json'>) => void {
  const ledger = ledger_of(world)
  const kept: Request = {
    ...request, sent_ms: world.clock.elapsed_ms(), id: null, outcome: 'waiting', stopped: false,
  }
  ledger.requests.push(kept)
  return ({ status, ok, json }) => {
    kept.outcome = ok ? 'accepted' : status === 0 || status >= 500 ? 'unknown' : 'refused'
    kept.id = (json?.id as string | undefined) ?? null
  }
}

const calm_ms_max = 600_000

const agent_started: Step = {
  name: 'an agent is started', weight: 4, calm: true, makes: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions } = await boards_list(browser)
    const all = sessions.filter(({ id }) => id !== 'default')
    if (all.length > 0) await agent_start(world, prng, browser, pick(prng, all).id)
  },
}
type Offer = { models: { id: string; efforts?: string[] }[]; chosen: string }

export async function agent_start(world: World, prng: Prng, browser: Browser, id: string) {
  const chat = await chat_read(browser, id)
  if (chat === null || (chat.startable ?? []).length === 0) return
  const agent = pick(prng, chat.startable!)
  const models = prng.chance(0.4)
    ? (await browser.ask(`${whiteboard}agent/models?session=${id}`)).json : null
  const offer = (models?.thinkers as Record<string, Offer> | undefined)?.[agent]
  const model = offer === undefined ? null : pick(prng, offer.models)
  const effort = model?.efforts !== undefined && prng.chance(0.6)
    ? pick(prng, model.efforts) : undefined
  const members = chat.members ?? []
  const left = members.filter(({ label }) => !there(chat).includes(label))
  const earlier = left.length > 0 && prng.chance(0.4) ? pick(prng, left).id : undefined
  const about = prng.chance(0.3) && earlier === undefined
    ? await about_some(prng, browser, id) : null
  const answer = await browser.ask(`${whiteboard}agent/start?session=${id}`, { json: {
    agent, ...(about !== null && { about }), ...(model !== null && { model: model.id }),
    ...(effort && { effort }),
    ...(earlier !== undefined && { chat: earlier }),
  } })
  world.note(`${agent} is started on ${id}: ${answer.status}`)
  if (answer.json?.code !== 'starting') world.works('start an agent', answer)
  if (!world.calm) return
  const well = untroubled(world)
  const count = members.length
  const came = await looked(world, browser, id, ({ members: now = [], listening = [] }) =>
    earlier === undefined ? now.length > count : listening.length > 0)
  if (well()) {
    world.works(`have the agent come${hears_gone(world) ? deaf : ''}`,
      { ok: came, status: answer.status, text: agent })
  }
  if (well() && came && about !== null && answer.ok) {
    await settled(world, 2000)
    if (well()) await panel_check(world, browser, about, await chat_read(browser, id))
  }
  await board_rests(world, prng, browser, id, 'answer what waited for an agent')
}

export async function looked(
  world: World,
  browser: Browser,
  board: string,
  held: (chat: Chat) => boolean,
): Promise<boolean> {
  for (let wait_ms = 100; wait_ms < calm_ms_max; wait_ms *= 1.5) {
    const chat = await chat_read(browser, board)
    if (chat !== null && held(chat)) return true
    await settled(world, wait_ms)
  }
  return false
}

export async function board_rests(
  world: World, prng: Prng, browser: Browser, board: string, what: string,
): Promise<void> {
  const well = untroubled(world)
  let left: readonly Item[] = []
  let cause = ''
  for (let wait_ms = 100; wait_ms < calm_ms_max; wait_ms *= 1.5) {
    const chat = await chat_read(browser, board)
    const waits = (chat?.items ?? []).filter((item) =>
      !ended(item) && answerable(world, item, chat!) && !names_nobody(item, chat!))
    left = waits.filter((item) => !ledger_of(world).told_apart(item.id))
    if (chat !== null && left.length === 0) return
    if (left.length > 0) cause = request_cause(world, board, chat!, left[0]!)
    const asked = chat === null ? [] : asks_left(chat)
    for (const one of [...waits, ...asked]) if (open(one)) {
      await question_answered(world, prng, browser, board, one)
      wait_ms = 100
    }
    await settled(world, wait_ms)
  }
  if (!well() || await handed_unsure(world, board)) return
  world.works(what + cause, { ok: false, status: 0, text: JSON.stringify(left) })
}

async function answered(
  world: World,
  prng: Prng,
  browser: Browser,
  board: string,
  answer: Answer,
  well: () => boolean,
): Promise<void> {
  const id = answer.json?.id as string | undefined
  if (!world.calm || id === undefined) return
  let last: Item | undefined
  await looked(world, browser, board, (chat) => {
    for (const one of questions_open(chat)) {
      void question_answered(world, prng, browser, board, one)
    }
    last = chat.items?.find((item) => item.id === id)
    return last !== undefined && ended(last)
  })
  if (!well() || (last?.state !== 'updated' && await handed_unsure(world, board))) return
  if (ledger_of(world).told_apart(id)) return
  const chat = last === undefined || ended(last) ? null : await chat_read(browser, board)
  const cause = chat === null ? '' : request_cause(world, board, chat, last!)
  world.works(`answer what is asked${cause}`, {
    ok: last?.state === 'updated', status: answer.status, text: JSON.stringify(last ?? null),
  })
}

export const clock_wrong = (world: World, { computer }: Browser, { json }: Answer): boolean =>
  json?.code === 'check_clock' && computer.date_ms() > world.mac.date_ms() + 5 * 60_000

export async function words_sent(world: World, prng: Prng, by: Browser, board: string) {
  const along = await along_with(world, prng, by, board)
  const browser = along?.browser ?? by
  const mark = world.mark('request', browser.person, board)
  const chat = prng.chance(0.4) ? await chat_read(browser, board) : null
  const here = (label: string) => !world.calm || there(chat).includes(label)
  const members = (chat?.members ?? []).filter(({ label }) => here(label))
  const to = members.length > 0 ? `@${pick(prng, members).label} ` : ''
  const words = to + world.words(prng, mark, (along === null ? 4000 : 1000) - to.length)
  const text = along?.text(words) ?? words
  const request_id = uuid_v7(prng, browser.computer.date_ms())
  const page = page_shown(world, prng, board)
  const json = { kind: 'sketch_notify', request_id, text, include_sketch: false,
    ...(page !== null && { page }), ...along?.json }
  const told = request_noted(world, { board, request_id, mark, ...along?.noted,
    ...(page !== null && { page }) })
  const well = untroubled(world)
  const send = () => browser.ask(`${whiteboard}event/v2?session=${board}`, { json })
  let answer = await send()
  for (let tries = 0; answer.status === 0 && tries < 2; tries += 1) answer = await send()
  told(answer)
  const with_it = Object.keys(along?.noted ?? {}).join()
  world.note(`words ${with_it} to the agents of ${board}: ${answer.status} ${answer.json?.id ??
    answer.json?.code ?? ''}`)
  if (!clock_wrong(world, browser, answer)) world.works('ask an agent', answer)
  await answered(world, prng, browser, board, answer, well)
}

export async function staffed(world: World, browser: Browser, board: string): Promise<void> {
  for (let tries = 0; tries < 20; tries += 1) {
    await settled(world, 500)
    const chat = await chat_read(browser, board)
    if ((world.calm ? free(world, chat) : chat?.members ?? []).length > 0) return
  }
}

const agents_asked: Step = {
  name: 'the agents of a board are asked', weight: 12, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null) return
    const chat = await chat_read(browser, board)
    const some = world.calm ? free(world, chat) : chat?.members ?? []
    if (chat !== null && some.length === 0) {
      if (chat.starting === undefined) await agent_start(world, prng, browser, board)
      await staffed(world, browser, board)
    }
    if (world.calm && free(world, await chat_read(browser, board)).length === 0) return
    const count = pick(prng, [1, 1, 1, 2, 4])
    await Promise.all(Array.from({ length: count }, () =>
      words_sent(world, prng, browser, board)))
  },
}

const agents_told: Step = {
  name: 'something is said to the agents', weight: 3,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null) return
    const sound = Buffer.alloc(prng.between(12, 3000), prng.below(256))
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(sound)
    const request_id = uuid_v7(prng, browser.computer.date_ms())
    const mark = prng.chance(0.4) ? world.mark('request', browser.person, board) : null
    const text = mark === null ? undefined : world.words(prng, mark, 1000)
    const told = request_noted(world, { board, request_id, mark, sound })
    const answer = await browser.ask(`${whiteboard}event/voice?session=${board}`, { json: {
      kind: 'sketch_notify', request_id, include_sketch: false, ...(text && { text }),
      voice: { session: board, type: 'audio/webm', seconds: prng.between(1, 100),
        audio: sound.toString('base64') },
    } })
    told(answer)
    world.note(`a recording to the agents of ${board}: ${answer.status} ${
      answer.json?.id ?? answer.json?.code ?? ''}`)
  },
}

const agents_shown: Step = {
  name: 'a picture is sent to the agents', weight: 3, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null) return
    if (world.calm && free(world, await chat_read(browser, board)).length === 0) return
    const drafts = Array.from({ length: pick(prng, [1, 1, 1, 2, 4]) }, () => {
      const [width, height] = [prng.between(1, 200), prng.between(1, 200)]
      return { width, height, bytes: png(prng, width, height) }
    })
    const [crop, ...crops] = drafts.map(({ width, height, bytes }) =>
      ({ session: board, width, height, png: Buffer.from(bytes).toString('base64') }))
    const request_id = uuid_v7(prng, browser.computer.date_ms())
    const mark = prng.chance(0.7) ? world.mark('request', browser.person, board) : null
    const text = mark === null ? undefined : world.words(prng, mark, 1000)
    const told = request_noted(world, { board, request_id, mark,
      pictures: drafts.map(({ bytes }) => bytes) })
    let first: object = crop!
    if (prng.chance(0.4)) {
      const { ok, status, json } = await browser.ask('/api/gifs/held', { json: { sheet: crop } })
      world.note(`a GIF held: ${status} ${json?.code ?? ''}`)
      if (ok) first = { session: board, held: picture_name(crop!.png) }
    }
    const well = untroubled(world)
    const send = () => browser.ask(`${whiteboard}event/crop?session=${board}`, { json: {
      kind: 'sketch_notify', request_id, include_sketch: false, crop: first,
      ...(crops.length > 0 && { crops }), ...(text && { text }),
    } })
    let answer = await send()
    if (answer.json?.code === 'gif_gone') {
      first = crop!
      answer = await send()
    }
    told(answer)
    world.note(`${drafts.length} pictures to the agents of ${board}: ${answer.status} ${
      answer.json?.id ?? answer.json?.code ?? ''}`)
    if (!clock_wrong(world, browser, answer)) world.works('send a picture to an agent', answer)
    await answered(world, prng, browser, board, answer, well)
  },
}

async function item_some(
  world: World,
  prng: Prng,
  browser: Browser,
  which: (item: Item) => boolean,
): Promise<{ board: string; item: Item } | null> {
  const board = await board_some(world, prng, browser)
  const chat = board === null ? null : await chat_read(browser, board)
  const some = (chat?.items ?? []).filter(which)
  return board === null || some.length === 0 ? null : { board, item: pick(prng, some) }
}

export const open = ({ question }: Asking): boolean =>
  question !== undefined && question.chosen === undefined

const askings = (chat: Chat | null): Asking[] => [...chat?.items ?? [], ...chat?.asked ?? []]

export const questions_open = (chat: Chat | null): Asking[] =>
  askings(chat).filter((one) => !ended(one) && open(one))

export function answerable(
  world: World, { claim, text, workflow }: Item, chat: Chat,
): boolean {
  const { members = [] } = chat
  const awake = there(chat)
  if (claim !== undefined) return awake.includes(claim.label)
  if (workflow !== undefined) return false
  const words = text?.toLowerCase() ?? ''
  const named = members.find(({ label }) => words.startsWith(`@${label} `.toLowerCase()))
  return named === undefined ? free(world, chat).length > 0 : awake.includes(named.label)
}

export const asks_left = (chat: Chat): Asked[] =>
  (chat.asked ?? []).filter((one) => !ended(one) && there(chat).includes(one.to))

export const ended = ({ state }: { state: string }) => state === 'updated' || state === 'failed'
import { along_with, page_shown } from './with_words'

const request_stopped: Step = {
  name: 'a request is stopped', weight: 2.5,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const found = await item_some(world, prng, browser, (item) => !ended(item))
    if (found === null) return
    const { board, item } = found
    for (const one of ledger_of(world).requests) if (one.id === item.id) one.stopped = true
    const answer = await browser.ask(`${whiteboard}event/stop?session=${board}`,
      { json: { id: item.id } })
    world.note(`the request ${item.id} is stopped: ${answer.status} ${answer.json?.code ?? ''}`)
  },
}

export async function question_answered(
  world: World,
  prng: Prng,
  browser: Browser,
  board: string,
  { id, question }: Asking,
): Promise<void> {
  const { key, choices, detail } = question!
  const { answering } = ledger_of(world)
  if (world.calm && answering.has(key)) return
  answering.add(key)
  const choice = prng.below(choices.length)
  ledger_of(world).choices.push({
    board, id, shown: detail ?? '', said: choices[choice]!,
    at_ms: world.clock.elapsed_ms(), used: false,
  })
  const answer = await browser.ask(`${whiteboard}event/choose?session=${board}`,
    { json: { id, key, choice } })
  if (!answer.ok) answering.delete(key)
  world.note(`${id} is answered “${choices[choice]}”: ${answer.status} ${
    answer.json?.code ?? ''}`)
  if (answer.json?.code === 'already_chosen') return
  const there = answer.ok ? [] : askings(await chat_read(browser, board))
  if (!answer.ok && !there.some(({ question }) => question?.key === key)) return
  world.works('answer what an agent asks', answer)
}

const question_chosen: Step = {
  name: 'what an agent asks is answered', weight: 5,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    const chat = board === null ? null : await chat_read(browser, board)
    const waiting = questions_open(chat)
    if (board === null || waiting.length === 0) return
    await question_answered(world, prng, browser, board, pick(prng, waiting))
  },
}

const answer_checked: Step = {
  name: 'an answer is ticked', weight: 1, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const found = await item_some(world, prng, browser, ended)
    if (found === null) return
    const ticked = await browser.ask(`${whiteboard}event/check?session=${found.board}`,
      { json: { id: found.item.id, checked: prng.chance(0.7) } })
    world.works('tick an answer', ticked)
  },
}

const agent_ended: Step = {
  name: 'an agent is ended', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    const chat = board === null ? null : await chat_read(browser, board)
    const members = chat?.members ?? []
    if (board === null || members.length === 0) return
    const { id, label } = pick(prng, members)
    const ledger = ledger_of(world)
    const agent = [...ledger.agents.values()].find((one) =>
      one.board === board && ledger.member(one) === id)
    const answer = await browser.ask(`${whiteboard}agent/end?session=${board}`,
      { json: { agent: label } })
    world.note(`${label} is ended on ${board}: ${answer.status}`)
    world.works('end an agent', answer)
    if (!answer.ok || agent === undefined) return
    ledger.ended(board, id)
    if (!world.calm) return
    const gone = () => [...agent.hosts].every((host) => host.gone)
    const why = hears_gone(world) ? deaf : ''
    world.works(`have the agent end${why}`, { ok: await waited(world, gone, calm_ms_max),
      status: answer.status, text: label })
    await board_rests(world, prng, browser, board, 'answer what an ended agent left')
  },
}

const thinking_chosen: Step = {
  name: 'how an agent thinks is chosen', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    const chat = board === null ? null : await chat_read(browser, board)
    const shown = Object.entries(chat?.thinking ?? {})
    if (board === null || shown.length === 0) return
    const [member, { efforts }] = pick(prng, shown)
    const chosen = await browser.ask(`${whiteboard}agent/thinking?session=${board}`,
      { json: { member, effort: pick(prng, efforts) } })
    world.works('choose how an agent thinks', chosen)
  },
}

const program_ended: Step = {
  name: 'a program of an agent is ended from outside', weight: 1.5,
  run: (world, prng) => {
    const all = [...world.mac.programs.values()].filter(({ options, name }) =>
      options.argv.includes('agent-host') || /^(claude|codex|agy|yink)/.test(name))
    if (all.length === 0) return
    const program = pick(prng, all)
    const signal = pick_weighted(prng, [['SIGKILL', 3], ['SIGTERM', 3], ['SIGHUP', 1],
      ['SIGINT', 1]])
    world.note(`${program.name} ${program.pid} is sent ${signal} from outside`)
    program.signal(signal)
  },
}

const chat_watched: Step = {
  name: 'a page waits for the chat of a board', weight: 1.5,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null) return
    let since = 0
    for (let count = prng.between(1, 8); count > 0; count -= 1) {
      const { json } = await browser.ask(
        `${whiteboard}chat?session=${board}&since=${since}&wait=1`)
      if (json === null) return
      since = Number(json.changes_count ?? 0)
    }
  },
}

export const life_steps: readonly Step[] = [
  agent_started, agents_asked, agents_told, agents_shown, request_stopped, question_chosen,
  answer_checked,
  agent_ended, thinking_chosen, program_ended, chat_watched,
]
