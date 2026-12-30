import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { Person } from '../../world/person'
import type { World } from '../../world/world'
import {
  gone_by, hand_made, hour_ms, minute_ms, moment, restarted, time_passes, work_begins,
  type Moment,
} from './common'

const most = { codes: 2, knocks: 8, guests: 8, drafts: 24, name: 24 } as const
const code_ms = 10 * minute_ms
const pass_ms = 4 * hour_ms
const pause_ms = 9 * minute_ms
const beside_ms = 20_000
const did = { least: 30, most: 70 }
const boards_max = 2
const people_max = 12
const reserved = ['owner', 'host', 'you', 'agent', 'system', 'admin', 'everyone', 'all'] as const
const path = '/api/multiplayer'
const rule = 'what the documentation promises'

type Code = {
  readonly code: string; readonly board: string; readonly by: Someone; readonly made: Moment
  over: string | null; knock: string | null
}
type Someone = {
  readonly browser: Browser; readonly person: Person
  state: 'outside' | 'waiting' | 'denied' | 'inside' | 'gone' | 'unsure'
  board: string; name: string; why: string
  knock: { id: string; secret: string } | null
  came: Moment; from: number; id: string | null
}
type Said = { readonly text: string; readonly board: string; lost: boolean }
type Draft = {
  readonly id: string; readonly by: Someone; readonly text: string; readonly hash: string
  readonly board: string; readonly pass: string | null
  state: 'pending' | 'accepted' | 'dismissed' | 'taken back'
  lost: boolean
}
type Chat = {
  messages?: { text: string }[]; drafts?: { id: string; state: string; text: string }[]
  guests?: { id: string; name: string }[]; knocks?: { id: string; name: string }[]
  invites?: unknown[]
}

class Door {
  readonly people: Someone[] = []
  readonly codes: Code[] = []
  readonly said: Said[] = []
  readonly drafts: Draft[] = []
  time_left: number

  constructor(readonly world: World, readonly prng: Prng, readonly boards: readonly string[]) {
    this.time_left = prng.chance(0.5) ? 2 : 0
  }

  tell(key: string, words: string, detail: unknown): void {
    if (!this.world.calm || !this.world.serving()) return
    this.world.finding(rule, `guests: ${key}`, words, JSON.stringify(detail).slice(0, 2000))
  }

  forget(): void {
    for (const one of [...this.drafts, ...this.said]) one.lost = true
  }

  live(code: Code): boolean | null {
    if (code.over !== null) return false
    const old = gone_by(this.world, code.made, code_ms)
    if (old === null) return null
    if (old) code.over = 'too old'
    return !old
  }

  inside(board?: string): Someone[] {
    for (const one of this.people) {
      if (one.state !== 'inside') continue
      const over = gone_by(this.world, one.came, pass_ms)
      if (over === false) continue
      one.state = over ? 'gone' : 'unsure'
      one.why = 'over after four hours'
    }
    return this.people.filter((one) => one.state === 'inside' &&
      (board === undefined || one.board === board))
  }

  async all_inside(): Promise<number> {
    const { json } = await this.world.stage.ask('/api/sessions')
    let count = 0
    for (const { id } of (json?.sessions ?? []) as { id: string }[]) {
      count += (await this.chat(id))?.guests?.length ?? 0
    }
    return count
  }

  async chat(board: string, by: Browser = this.world.stage): Promise<Chat | null> {
    const { ok, json } = await by.ask(`${path}/chat?session=${board}`)
    return ok ? json as Chat : null
  }

  asks = (sub: string, board: string, json: object, by: Browser = this.world.stage) =>
    by.ask(`${path}/${sub}?session=${board}`, { json })
}

const calls: readonly Someone['state'][] = ['outside', 'denied', 'gone']

function somebody(door: Door): Someone | null {
  const { world, prng, people } = door
  const outside = people.filter(({ state }) => calls.includes(state))
  if (outside.length > 0 && (people.length >= people_max || prng.chance(0.4))) {
    return pick(prng, outside)
  }
  if (people.length >= people_max) return null
  const person = new Person(`caller${people.length + 1}`, 'guest')
  const browser = world.device(person, 'phone', `${person.name}-${prng.below(1e6)}`)
  world.browsers.splice(world.browsers.indexOf(browser), 1)
  const one: Someone = { browser, person, state: 'outside', board: '', name: '', why: '',
    knock: null, came: moment(world), from: 0, id: null }
  people.push(one)
  return one
}

async function invited(door: Door): Promise<void> {
  const { world, prng, codes } = door
  const board = pick(prng, door.boards)
  const elsewhere = door.inside().filter((one) => one.board !== board)
  const by = elsewhere.length > 0 && prng.chance(0.15) ? pick(prng, elsewhere) : somebody(door)
  if (by === null) return
  const answer = await door.asks('invite', board, {})
  const code = answer.json?.code as string | undefined
  if (!answer.ok || code === undefined) return
  world.secret(code, 'guest link', by.person)
  by.person.links.add(board)
  codes.push({ code, board, by, made: moment(world), over: null, knock: null })
  const live = codes.filter((one) => one.board === board && door.live(one) !== false)
  for (const old of live.slice(0, -most.codes)) old.over = 'the oldest of three'
}

async function looked(door: Door): Promise<void> {
  if (door.codes.length === 0) return
  const one = pick(door.prng, door.codes)
  const answer = await one.by.browser.ask(`${path}/invite-info?code=${one.code}`)
  const may_come_back = one.over === 'used'
  if (answer.status !== 0 && !may_come_back) code_judged(door, one, answer.ok, 'read')
}

function codes_end(door: Door, why: string, board: string | null): void {
  for (const code of door.codes) {
    if (board !== null && code.board !== board) continue
    if (code.over === null || code.over === 'used') code.over = why
  }
}

function code_judged(door: Door, code: Code, ok: boolean, how: string): void {
  const live = door.live(code)
  if (live === null || ok === live) return
  const where = code.by.state === 'inside' ? ', for one who is in another room' : ''
  door.tell(ok ? `a code works, ${code.over}` : `a code does not work${where}`,
    ok ? `A code is taken that should not work any more: ${code.over}.`
      : `A code does not work that was made ${
        Math.round((door.world.clock.elapsed_ms() - code.made.ms) / 1000)} s ago and never used.`,
    { how, board: code.board })
  if (where === '') code.over ??= 'refused'
}

async function name_not(door: Door, board: string): Promise<string> {
  const { json } = await door.world.stage.ask(`/api/whiteboard/chat?session=${board}`)
  const owner = await door.world.stage.ask(`${path}/name`)
  const labels = ((json?.members ?? []) as { label: string }[]).map(({ label }) => label)
  const kinds = [reserved, labels, [String(owner.json?.name ?? '')].filter((name) => name !== '')]
  return pick(door.prng, pick(door.prng, kinds.filter(({ length }) => length > 0)))
}

async function knocked(door: Door): Promise<void> {
  const { world, prng, codes } = door
  if (codes.length === 0) return
  const code = pick_weighted(prng, codes.map((one) => [one, door.live(one) ? 6 : 1] as const))
  const { by, board } = code
  if (!calls.includes(by.state)) return
  const mark = world.mark('person name', by.person, board)
  const wrong = prng.chance(0.25)
  const styled = (name: string) =>
    pick(prng, [name, name.toUpperCase(), ` ${name} `, name[0]!.toUpperCase() + name.slice(1)])
  const name = !wrong ? `Ann ${mark.word}`
    : prng.chance(0.8) ? styled(await name_not(door, board))
      : `${mark.word} ${'x'.repeat(most.name - 10)}`
  const answer = await by.browser.ask(`${path}/knock`, { json: { code: code.code, name } })
  if (answer.status === 0) return
  if (wrong) {
    if (!answer.ok) return
    code.over = 'used'
    by.state = 'unsure'
    return door.tell('a name is taken that is not theirs',
      `A guest is called “${name}”, as only the person, an agent or a part of Yink’s is.`, name)
  }
  const waiting = ((await door.chat(board))?.knocks ?? []).length
  if (answer.status === 429 && waiting >= most.knocks) return
  const id = answer.json?.id as string | undefined
  if (answer.ok && id !== undefined && id === code.knock) return
  code_judged(door, code, answer.ok, 'knock')
  if (!answer.ok) return
  code.over = 'used'
  code.knock = id ?? null
  Object.assign(by, { state: 'waiting', board, name, knock: answer.json as Someone['knock'] })
}

async function let_in(door: Door): Promise<void> {
  const { world, prng, people } = door
  const waiting = people.filter(({ state }) => state === 'waiting')
  if (waiting.length === 0) return
  const one = pick(prng, waiting)
  const [board, admit] = [one.board, prng.chance(0.8)]
  const asked = moment(world)
  const answer = await door.asks(admit ? 'admit' : 'deny', board, { knock_id: one.knock!.id })
  if (answer.status === 0) return void (one.state = 'unsure')
  if (admit && answer.status === 409 && await door.all_inside() >= most.guests) return
  if (!answer.ok) {
    one.state = 'unsure'
    return door.tell('one at the door cannot be answered',
      'Somebody waits at the door, and can neither be let in nor turned away.', answer.text)
  }
  one.state = admit ? 'inside' : 'denied'
  one.came = asked
  one.from = door.said.length
  if (admit) world.guest_let_in(one.person, board, asked.ms)
  await told_at_door(door, one, admit)
}

async function told_at_door(door: Door, one: Someone, admit: boolean): Promise<void> {
  const { id, secret } = one.knock!
  const answer = await one.browser.ask(`${path}/knock/poll`, { json: { id, secret } })
  const state = answer.json?.state as string | undefined
  if (state !== (admit ? 'admitted' : 'denied')) {
    one.state = 'unsure'
    return door.tell('one at the door is told otherwise',
      `Whoever was ${admit ? 'let in' : 'turned away'} is told: ${state ?? answer.status}.`,
      answer.text)
  }
  for (const [, value] of one.browser.cookies) {
    door.world.secret(value, 'guest token', one.person)
  }
  one.id = (answer.json?.guest as { id?: string } | undefined)?.id ?? null
}

async function talked(door: Door): Promise<void> {
  const { world, prng, boards } = door
  const by = prng.chance(0.5) ? null : pick(prng, [null, ...door.inside()])
  const board = by?.board ?? pick(prng, boards)
  const mark = world.mark('people message', by?.person ?? world.you, board)
  const text = world.words(prng, mark, 300)
  const answer = await door.asks('chat', board, { text }, by?.browser)
  if (answer.ok) door.said.push({ text: text.trim(), board, lost: false })
  else if (answer.status !== 0) {
    door.tell('one inside cannot speak', 'What is said among the people of a board is refused.',
      { by: by?.name, status: answer.status, text: answer.text })
  }
}

async function suggested(door: Door): Promise<void> {
  const { world, prng, drafts } = door
  const inside = door.inside()
  if (inside.length === 0) return
  const by = pick(prng, inside)
  const mark = world.mark('guest suggestion', by.person, by.board)
  const text = world.words(prng, mark, 300)
  const answer = await door.asks('draft', by.board, { text, shape_ids: [] }, by.browser)
  const draft = answer.json?.draft as { id: string; bundle_hash: string } | undefined
  if (draft !== undefined) {
    drafts.push({ id: draft.id, by, text: text.trim(), hash: draft.bundle_hash,
      board: by.board, pass: by.id, state: 'pending', lost: false })
  } else if (answer.status !== 0 && answer.json?.code !== 'drafts_full') {
    door.tell('one inside cannot ask', 'What a guest suggests to the agents is refused.',
      { status: answer.status, text: answer.text })
  }
}

async function settled_draft(door: Door): Promise<void> {
  const { prng, drafts } = door
  const inside = new Set(door.inside())
  const some = drafts.filter(({ by, pass, lost }) => inside.has(by) && by.id === pass && !lost)
  if (some.length === 0) return
  const one = pick(prng, some)
  const pending = one.state === 'pending'
  const { board, by: { browser } } = one
  const how = pick(prng, ['taken back', 'dismissed', 'wrong hash'] as const)
  const answer = how === 'taken back'
    ? await door.asks('draft/cancel', board, { draft_id: one.id }, browser)
    : await door.asks('draft/decide', board, { draft_id: one.id, action: 'dismiss',
      bundle_hash: how === 'wrong hash' ? '0'.repeat(16) : one.hash })
  if (answer.status === 0) return
  const may = pending && how !== 'wrong hash'
  if (answer.ok && may) one.state = how
  if (answer.ok === may || (answer.ok && one.state === how)) return
  door.tell(may ? `a suggestion cannot be ${how}` : `a suggestion is ${how} after it was over`,
    `A suggestion that is ${one.state} is ${how}, and that is ${answer.ok ? 'done' : 'refused'}.`,
    answer.text)
}

async function sent_away(door: Door): Promise<void> {
  const { prng } = door
  const inside = door.inside().filter(({ id }) => id !== null)
  if (inside.length === 0) return
  const one = pick(prng, inside)
  const all = prng.chance(0.3)
  const answer = await door.asks('kick', one.board, all ? { all: true } : { guest_id: one.id })
  if (!answer.ok) return
  for (const each of all ? door.inside(one.board) : [one]) {
    each.state = 'gone'
    each.why = 'sent away'
    each.person.end(door.world.clock.elapsed_ms())
  }
  if (!all) return
  codes_end(door, 'the room was ended', one.board)
  for (const each of door.people) {
    if (each.board === one.board && each.state === 'waiting') each.state = 'unsure'
  }
}

async function while_passes(door: Door): Promise<void> {
  const { prng, world } = door
  if (door.time_left === 0) return
  door.time_left -= 1
  const now_ms = world.clock.elapsed_ms()
  const ends = [...door.codes.filter((one) => door.live(one)).map(({ made }) => made.ms + code_ms),
    ...door.inside().map(({ came }) => came.ms + pass_ms)]
    .filter((at_ms) => at_ms > now_ms + beside_ms * 2)
  if (ends.length === 0) return
  const ms = pick(prng, ends) - now_ms + beside_ms * pick(prng, [-1, 1])
  await time_passes(world, ms)
  await held(door, ms > pause_ms ? ', after a pause' : '')
  if (ms > pause_ms) door.forget()
  for (const one of door.people) if (one.state === 'waiting') one.state = 'unsure'
}

async function begun_again(door: Door): Promise<void> {
  await restarted(door.world, door.prng)
  door.forget()
  codes_end(door, 'the board was started again', null)
  for (const one of door.people) {
    if (one.state === 'inside') one.why = 'the board was started again'
    if (one.state === 'inside') one.state = 'gone'
    if (one.state === 'waiting') one.state = 'unsure'
  }
}

async function held(door: Door, when = ''): Promise<void> {
  for (const board of door.boards) await board_held(door, board, when)
  for (const one of door.people) if (one.id !== null) await one_held(door, one, when)
}

async function board_held(door: Door, board: string, when: string): Promise<void> {
  const chat = await door.chat(board)
  if (chat === null) return
  const inside = door.inside(board).map(({ name }) => name)
  const listed = (chat.guests ?? []).map(({ name }) => name)
  const known = new Set(door.people.map(({ name }) => name))
  const gone = inside.find((name) => !listed.includes(name))
  const more = listed.find((name) => known.has(name) && !inside.includes(name) &&
    !door.people.some((one) => one.name === name && one.state === 'unsure'))
  if (gone !== undefined || more !== undefined) {
    door.tell(gone !== undefined ? 'one inside is not named' : 'one who is gone is named',
      'The person is not told rightly who is in a room.', { board, inside, listed })
  }
  const codes = door.codes.filter((one) => one.board === board && door.live(one)).length
  if ((chat.invites ?? []).length < codes) {
    door.tell('an open code is not named', 'The person is not told of a code that still works.',
      { board, codes, listed: chat.invites?.length })
  }
  drafts_held(door, chat, door.drafts.filter((one) => one.board === board),
    `the person${when}`)
}

function drafts_held(door: Door, chat: Chat, drafts: readonly Draft[], whom: string): void {
  for (const { id, state, text, lost } of drafts) {
    if (lost) continue
    const found = (chat.drafts ?? []).find((one) => one.id === id)
    if (state !== 'pending' && found === undefined) continue
    const told = state === 'taken back' ? 'dismissed' : state
    if (found?.state === told && found.text.trim() === text) continue
    door.tell(`a suggestion is not told as it is, to ${whom}`,
      `A suggestion that is ${state} is told to ${whom} otherwise: ` +
        `${found?.state ?? 'not at all'}.`,
      { text, found })
  }
}

async function one_held(door: Door, one: Someone, when: string): Promise<void> {
  const inside = door.inside().includes(one)
  const { ok, status, json } = await one.browser.ask(`${path}/me`)
  if (status === 0 || one.state === 'unsure') return
  const guest = ok && json?.role === 'guest'
  if (guest !== inside) {
    door.tell(inside ? 'one inside is kept out' : `one is still in, ${one.why}`,
      inside ? 'A guest who was let in is not let on to the board any more.'
        : `A guest whose time is over is still in: ${one.why}.`, { status, json })
    one.state = 'unsure'
  }
  if (!inside || !guest) return
  const chat = await door.chat(one.board, one.browser)
  if (chat === null) return
  const wanted = door.said.slice(one.from)
    .filter(({ board, lost }) => board === one.board && !lost)
  const told = (chat.messages ?? []).map(({ text }) => text.trim())
  const before = door.said.slice(0, one.from).find(({ text }) => told.includes(text))
  const missing = wanted.find(({ text }) => !told.includes(text))
  if (before !== undefined || missing !== undefined) {
    door.tell(before !== undefined ? 'one is told what was said before'
      : `a word is not told${when}`,
      before !== undefined ? 'A guest is shown what people said before they came in.'
        : 'A guest is not shown what people said while they were in.', { before, missing, told })
  }
  const own = door.drafts.filter(({ by, pass }) => by === one && pass === one.id)
  drafts_held(door, chat, own, `a guest${when}`)
  const ids = new Set(own.map(({ id }) => id))
  const others = (chat.drafts ?? []).find(({ id }) => !ids.has(id))
  if (others !== undefined) {
    door.tell('one is told what another suggests',
      'A guest is shown what another one asks.', others)
  }
}

const acts: readonly (readonly [(door: Door) => Promise<void>, number])[] = [
  [invited, 5], [looked, 2], [knocked, 7], [let_in, 7], [talked, 5], [suggested, 4],
  [settled_draft, 3], [sent_away, 1.2], [while_passes, 0.8], [begun_again, 0.3],
]

export async function door_story(
  world: World, prng: Prng, boards: readonly string[],
): Promise<void> {
  const door = new Door(world, prng, boards.slice(0, boards_max))
  const agent = prng.chance(0.4) ? await hand_made(world, prng, pick(prng, door.boards)) : null
  const work = work_begins(world)
  for (let left = prng.between(did.least, did.most); left > 0 && !work.over(); left -= 1) {
    await pick_weighted(prng, acts)(door)
    if (left % 4 === 0) await held(door)
  }
  await held(door)
  await agent?.leaves()
  for (const board of door.boards) await door.asks('kick', board, { all: true })
  for (const { person, browser } of door.people) {
    person.end(world.clock.elapsed_ms())
    browser.program.finish({ code: 0, signal: null, error: null })
  }
  for (const { person } of world.browsers) {
    if (person.kind !== 'guest') continue
    for (const board of door.boards) person.end(world.clock.elapsed_ms(), board)
  }
}
