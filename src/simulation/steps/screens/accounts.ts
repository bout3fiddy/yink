// What a press on a page sets off, told to the run as the steps that ask the board themselves tell
// it: a board that is asked to go, a guest who is let in, a device that is given up.

import { createHash } from 'node:crypto'
import { ledger_of, workflow_noted } from '../../agents/ledger'
import { addressed_to } from '../../../shared/addressed'
import type { Page } from '../../screen/page'
import type { Screens } from '../../screen/screens'
import type { Json } from '../../world/effects'
import type { World } from '../../world/world'
import { flows_read } from '../agents/flows'
import { chat_read, request_noted, whiteboard } from '../agents/life'
import { device_given_away } from '../people'
import { counted_sent } from './counted'
import { label_of } from './hands'
import { sound_given, sound_leaves, talks_taken_back, told_check } from './said'

type Told = ((status: number, answer?: Response) => void) | null
type Account = (world: World, json: Json, board: string | null, page: Page) => Told | Promise<Told>

const text = (value: unknown): string | null => typeof value === 'string' ? value : null
const done = (status: number) => status >= 200 && status < 300

// One of those who wait at a board is let in. Which of them is known to Yink alone.
export function guest_admitted(world: World, board: string): (status: number) => void {
  const asked_ms = world.clock.elapsed_ms()
  const waiting = world.browsers.filter(({ person }) =>
    person.kind === 'guest' && person.links.has(board) && !person.allowed(board, asked_ms))
  return (status) => {
    if (status !== 0 && !done(status)) return
    for (const one of waiting) {
      world.guest_let_in(one.person, board, asked_ms)
      // The number from an earlier time ended with that time.
      world.guest_ids.delete(one)
    }
  }
}

// The person removes one of their devices, or all.
function devices_removed(world: World, id: string | null): Told {
  return (status) => {
    if (status !== 0 && !done(status)) return
    const named = [...world.paired].filter(({ device_id }) => id === null || device_id === id)
    // Of one whose number nobody learned it is not known whether it was meant.
    const gone = named.length > 0 ? named
      : [...world.paired].filter(({ device_id }) => device_id === null)
    for (const browser of gone) {
      device_given_away(world, browser, status !== 0 && named.length > 0)
      world.note(`${browser.computer.host.name} is removed`)
    }
  }
}

// The films a run's pages sent ahead of the message that names them, by the hash of their bytes.
const films = new WeakMap<World, Map<string, Uint8Array>>()

function film_kept(world: World, bytes: Uint8Array): void {
  const all = films.get(world) ?? new Map<string, Uint8Array>()
  films.set(world, all.set(createHash('sha256').update(bytes).digest('hex'), bytes))
}

// What an agent must get with a message, byte by byte.
function came_with(world: World, json: Json) {
  const { crop, crops = [], voice, video, selection } = json as {
    selection?: { ids: string[] }
    crop?: { png: string }; crops?: { png: string }[]
    voice?: { audio: string }; video?: { bytes: number; sha256: string }
  }
  const pictures = [...crop === undefined ? [] : [crop], ...crops]
    .map(({ png }) => Buffer.from(png, 'base64'))
  const seen = video === undefined ? undefined : films.get(world)?.get(video.sha256)
  return {
    ...(pictures.length > 0 && { pictures }),
    ...(seen !== undefined ? { video: seen } : video !== undefined && { film: video }),
    ...(selection !== undefined && { chosen: selection.ids }),
    ...(voice !== undefined && { sound: Buffer.from(voice.audio, 'base64') }),
  }
}

// With whom the chat was open at the last press on a page, and the words that stood there to send.
type Writing = { readonly to: string; readonly words: string }
const writing = new WeakMap<Page, Writing>()

function writing_noted(page: Page): void {
  const chat = page.window.document.querySelector('.chat')
  const to = chat?.querySelector('.chat__head .chat__switch-name')?.textContent ?? ''
  const fields = [...chat?.querySelectorAll('textarea,[contenteditable="true"]') ?? []]
  const words = fields.map((one) => (one as unknown as HTMLTextAreaElement).value ??
    one.textContent ?? '').join(' ').trim()
  writing.set(page, { to, words })
}

// Words go to the agent whose name stood above them when they were sent, unless they name
// another at their beginning.
function addressed_check(world: World, page: Page, board: string, sent: string): void {
  const at = writing.get(page)
  const heard = page.heard.get('/api/whiteboard/chat')
  if (at === undefined || at.words.startsWith('@') || heard?.board !== board) return
  const [mark] = world.marks.in(sent)
  if (mark === undefined || !at.words.includes(mark.word)) return
  const { members = [] } = JSON.parse(heard.text) as { members?: { label: string }[] }
  const names = members.map(({ label }) => label)
  if (!names.includes(at.to) || addressed_to(sent, names) === at.to) return
  world.finding('every page shows what it was told', 'words go to another than the chat names',
    'Words written to one agent are sent to another, or to nobody by name.',
    `chat with: ${at.to}, agents: ${names.join(', ')}\nsent: ${sent.slice(0, 300)}`)
}

type Voice = { audio: string; seconds: number; peaks?: number[] }

function voice_given(world: World, page: Page, id: string, voice: unknown): () => void {
  if (voice === undefined) return () => {}
  const { audio, seconds, peaks = [] } = voice as Voice
  told_check(world, page, audio, seconds, peaks)
  return sound_given(world, page, { name: `message ${id}`, piece: 0, audio })
}

// Talk beside a drawing goes a piece at a time, each a second or so of one stretch.
const talked: Account = (world, json, _board, page) => {
  const { take, phrase = 0, piece = 0, audio } = json as
    { take: string; phrase?: number; piece?: number; audio: string }
  const kept = sound_given(world, page, { name: `take ${take}, stretch ${phrase}`, piece, audio })
  return (status) => done(status) && kept()
}

// Words for an agent, however they were given. The board tells of them by the number they have
// here.
const asked: Account = (world, json, board, page) => {
  const { request_id } = json
  if (board === null || typeof request_id !== 'string') return null
  addressed_check(world, page, board, text(json.text) ?? '')
  const { requests } = ledger_of(world)
  // The page sends the same once more when no answer came.
  if (requests.some((one) => one.request_id === request_id)) return null
  const [mark = null] = world.marks.in(text(json.text) ?? '')
  const told = request_noted(world, { board, request_id, mark, ...came_with(world, json) })
  const kept = voice_given(world, page, request_id, json.voice)
  return (status, answer) => {
    if (done(status)) kept()
    told({ ok: done(status), status, json: null })
    // The number the board gives it comes a moment later, with the body.
    void answer?.clone().json().then((json: Json) => told({ ok: done(status), status, json }),
      () => {})
  }
}

// What stood in the question somebody answered last on a page, and on what they pressed for it.
type Shown = { readonly shown: string; readonly said: string }
const answered_last = new WeakMap<Page, Shown>()

function answer_noted(page: Page, on: Element | null): void {
  const card = on?.closest('.chat__question') ?? null
  const choice = on?.closest('button') ?? null
  if (card === null || choice === null) return
  const shown = card.querySelector('.chat__question-detail')?.textContent ?? ''
  answered_last.set(page, { shown, said: choice.textContent ?? '' })
}

// The person says what an agent may do. What they were shown is what stood on their page.
const answered: Account = (world, json, board, page) => {
  const id = text(json.id)
  const last = answered_last.get(page)
  if (id === null || board === null || last === undefined) return null
  const at_ms = world.clock.elapsed_ms()
  ledger_of(world).choices.push({ board, id, ...last, at_ms, used: false })
  return null
}

const agent_ended: Account = async (world, json, board) => {
  const { members = [] } = board === null ? {} : await chat_read(world.stage, board) ?? {}
  const member = members.find(({ label }) => label === json.agent)
  if (board === null || member === undefined) return null
  return (status) => done(status) && ledger_of(world).ended(board, member.id)
}

const workflow_changed: Account = async (world, json) => {
  const { runs = [] } = json.action === 'stop' ? await flows_read(world.stage) ?? {} : {}
  const stopped = runs.find(({ id }) => id === json.run)
  return (status) => done(status) && workflow_told(world, json, stopped?.request_id ?? null)
}

function workflow_told(world: World, json: Json, stopped: string | null): void {
  if (stopped !== null) ledger_of(world).runs_stopped.add(stopped)
  const [mark] = world.marks.in(text(json.recipe) ?? '')
  if (mark !== undefined) workflow_noted(world, json.id, mark.word)
  if (json.action === 'remove') workflow_noted(world, json.id, null)
}

// Whoever talks to a page.
const sounds: Record<string, Account> = {
  [`${whiteboard}take/piece`]: talked,
  [`${whiteboard}voice/early`]: (world, json, _board, page) => {
    sound_leaves(world, page, text(json.audio) ?? '')
    return null
  },
}

const accounts: Record<string, Account> = {
  ...sounds,
  [`${whiteboard}event/v2`]: asked, [`${whiteboard}event/voice`]: asked,
  [`${whiteboard}event/crop`]: asked, [`${whiteboard}event/choose`]: answered,
  [`${whiteboard}agent/end`]: agent_ended, '/api/workflows': workflow_changed,
  [`${whiteboard}event/stop`]: (world, json) => {
    for (const one of ledger_of(world).requests) if (one.id === json.id) one.stopped = true
    return null
  },
  '/api/sessions/delete': (world, json) => {
    const id = text(json.session)
    if (id === null) return null
    world.board_ending(id)
    return (status) => done(status) && world.board_ended(id)
  },
  '/api/projects/delete': (world, json) => {
    world.slots.end(`project name ${text(json.project)}`)
    return null
  },
  '/api/multiplayer/admit': (world, _json, board) =>
    board === null ? null : guest_admitted(world, board),
  '/api/multiplayer/kick': (world, json, board) => (status) => {
    if (!done(status) || board === null) return
    for (const [{ person }, id] of world.guest_ids) {
      if (json.all === true || json.guest_id === id) person.end(world.clock.elapsed_ms(), board)
    }
  },
  '/api/devices/forget-one': (world, json) => devices_removed(world, text(json.id) ?? ''),
  '/api/devices/forget': (world) => devices_removed(world, null),
}

export function accounts_keep(screens: Screens): void {
  screens.on_act = (page, on) => {
    writing_noted(page)
    answer_noted(page, on)
    if (page.pressed !== null) talks_taken_back(screens.world, page, label_of(page.pressed))
  }
  screens.on_asked = async (page: Page, request: Request): Promise<Told> => {
    if (request.method === 'GET') return null
    await counted_sent(screens.world, page, request.clone())
    const { pathname, searchParams } = new URL(request.url)
    const own = page.device.browser.person.kind === 'you'
    if (own && pathname === `${whiteboard}video`) {
      film_kept(screens.world, new Uint8Array(await request.arrayBuffer()))
      return null
    }
    const account = (own ? accounts : sounds)[pathname]
    if (account === undefined) return null
    const json = await request.json().catch(() => ({})) as Json
    return account(screens.world, json, searchParams.get('session'), page)
  }
}
