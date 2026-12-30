import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { atom, useValue, type Atom } from 'tldraw'
import { assert, AssertionError } from '../shared/assert'
import { member_chat } from '../shared/board_member'
import { voice_peak_max, voice_peaks_max } from '../shared/chat_voice'
import type { ChatProps } from './chat_pane'
import { held_shown } from './chat_state'
import type { ChatScope } from './chat_scope'
import { touch_screen } from './finger'
import { icon_microphone, icon_pause, icon_stop } from './icons'
import { use_features } from './features_data'
import { use_voice_flick } from './voice_flick'
import { page_holds } from './page_hold'
import { slot_get, slot_release } from './composer_slots'
import { use_queue_words } from './voice_queue'
import {
  formats,
  late_text,
  microphone_permission_read,
  silent_text,
  voice_ability,
  VoiceError,
  type VoiceSpent,
  type Recording,
  type VoiceAbility,
} from './voice_record'
import { voice_continuable, voice_keep, voice_spent, voice_strip } from './voice_kept'
import { strip_level_max, type VoiceStrip } from './voice_strip'
import { Button } from './button'
import { Fold, Grow } from './motion'

export type Voice = ReturnType<typeof use_voice>

const insecure_text = 'Voice needs a secure link. Open this board over https, or on the computer.'
const unjoined_text = 'Could not add that to the recording. What you had is still here.'

type Capture =
  | { phase: 'idle' }
  | {
      phase: 'starting'
      raw: boolean
      session: string
      chat: string | undefined
      press: object
    }
  | {
      phase: 'recording' | 'paused'
      raw: boolean
      held: Recording
      session: string
      chat: string | undefined
    }
  | {
      phase: 'saving'
      raw: boolean
      held: Recording
      session: string
      chat: string | undefined
      place: Place
      kept: Promise<Saved>
    }

type Owner = Atom<Capture>
type Place = { chat: string | undefined }
type Saved = { kept: boolean; chat: string | undefined }
type Trouble = {
  session: string
  chat: string | undefined
  text: string
  threadless: boolean
}
type TroubleSet = (session: string, chat: string | undefined, text: string) => void
const troubles_max = 64

function last_index<T>(items: readonly T[], test: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (test(items[index]!)) return index
  }
  return -1
}

function use_trouble(
  session: string,
  at: string | undefined,
  threadless: boolean,
  sole: string | undefined,
) {
  const [troubles, troubles_set] = useState<readonly Trouble[]>([])
  const same = (one: Trouble, for_session: string, chat: string | undefined) =>
    one.session === for_session && one.threadless === threadless && one.chat === chat
  const place = (for_session: string, chat: string | undefined) =>
    chat === undefined && for_session === session ? sole : chat
  const trouble_set: TroubleSet = (for_session, chat, text) =>
    troubles_set((prior) => {
      const where = place(for_session, chat)
      const rest = prior.filter((one) => !same(one, for_session, where))
      if (text === '') return rest.length === prior.length ? prior : rest
      return [...rest, { session: for_session, chat: where, text, threadless }].slice(-troubles_max)
    })
  const move = (before: string | undefined, chat: string | undefined) =>
    troubles_set((prior) => {
      if (before !== undefined || chat === undefined) return prior
      const where = place(session, undefined)
      const index = last_index(prior, (one) => same(one, session, where))
      if (index < 0) return prior
      const moved = { ...prior[index]!, chat }
      const rest = prior.filter(
        (one, at_index) => at_index !== index && !same(one, session, chat),
      )
      return [...rest, moved].slice(-troubles_max)
    })
  const index = last_index(
    troubles,
    (one) =>
      one.session === session &&
      one.threadless === threadless &&
      (at === undefined
        ? one.chat === undefined || (sole !== undefined && one.chat === sole)
        : one.chat === at),
  )
  const text = index < 0 ? '' : troubles[index]!.text
  return { text, set: trouble_set, move }
}

type SaveTurn = { readonly session: string; readonly place: Place; done: boolean }
type SaveQueue = { readonly turns: SaveTurn[]; changed: Promise<void>; changed_end: () => void }

const save_queues = new WeakMap<Owner, SaveQueue>()

function save_queue_begin(): SaveQueue {
  let end = () => {}
  const changed = new Promise<void>((resolve) => (end = resolve))
  return { turns: [], changed, changed_end: end }
}

function save_queue_wake(queue: SaveQueue): void {
  queue.changed_end()
  let end = () => {}
  queue.changed = new Promise<void>((resolve) => (end = resolve))
  queue.changed_end = end
}

function save_turn_begin(owner: Owner, session: string, place: Place): SaveTurn {
  let queue = save_queues.get(owner)
  if (queue === undefined) {
    queue = save_queue_begin()
    save_queues.set(owner, queue)
  }
  const turn: SaveTurn = { session, place, done: false }
  queue.turns.push(turn)
  return turn
}

function save_turn_same(one: SaveTurn, two: SaveTurn): boolean {
  return one.session === two.session && one.place.chat === two.place.chat
}

async function save_turn_wait(owner: Owner, turn: SaveTurn): Promise<void> {
  for (;;) {
    const queue = save_queues.get(owner)
    if (queue === undefined) return
    const before = queue.turns.slice(0, queue.turns.indexOf(turn))
    const blocking = before.some((one) => !one.done && save_turn_same(one, turn))
    if (!blocking) return
    await queue.changed
  }
}

function save_turn_end(owner: Owner, turn: SaveTurn): void {
  turn.done = true
  const queue = save_queues.get(owner)
  if (queue === undefined) return
  const at = queue.turns.indexOf(turn)
  if (at >= 0) queue.turns.splice(at, 1)
  save_queue_wake(queue)
  if (queue.turns.length === 0) save_queues.delete(owner)
}

function save_moved(owner: Owner): void {
  const queue = save_queues.get(owner)
  if (queue !== undefined) save_queue_wake(queue)
}

function recording_save(owner: Owner, trouble_set: TroubleSet): Promise<Saved> {
  const current = owner.get()
  assert(current.phase === 'recording' || current.phase === 'paused', 'something is recorded')
  const { held, session, chat, raw } = current
  const place: Place = { chat }
  const turn = save_turn_begin(owner, session, place)
  const done = (added: boolean, said = '') => {
    const now = owner.get()
    if (now.phase === 'saving' && now.held === held) owner.set({ phase: 'idle' })

    if (said) trouble_set(session, place.chat, said)

    return added
  }
  const kept: Promise<Saved> = held.finish().then(
    async (piece) => {
      try {
        if (discarded.has(held)) return { kept: false, chat: place.chat }
        await save_turn_wait(owner, turn)
        if (discarded.has(held)) return { kept: false, chat: place.chat }
        const added = voice_keep(session, place.chat, piece, held)
        return { kept: added ? done(true) : done(false, unjoined_text), chat: place.chat }
      } finally {
        save_turn_end(owner, turn)
      }
    },
    async (error) => {
      try {
        if (!(error instanceof VoiceError)) throw error
        return { kept: done(false, error.message), chat: place.chat }
      } finally {
        save_turn_end(owner, turn)
      }
    },
  )
  const saving: Capture = { phase: 'saving', raw, held, session, chat, place, kept }
  const release = page_holds(() => true)
  kept.then(release, release)
  owner.set(saving)
  return kept
}

const discarded = new WeakSet<Recording>()

function recording_of(owner: Owner) {
  const current = owner.get()
  return 'held' in current && current.phase !== 'saving' ? current.held : null
}

function recording_live(owner: Owner): boolean {
  const now = owner.get()
  return now.phase === 'recording' && !now.raw
}

type Start = {
  scope: ChatScope | null
  session: string
  chat: string | undefined
  spent: VoiceSpent
  raw: boolean
  full: () => void
  still: (chat: string | undefined) => boolean
  trouble_set: TroubleSet
}

async function recording_start(
  owner: Owner,
  { scope, session, chat, spent, raw, full, still, trouble_set }: Start,
) {
  if (scope === null) return

  const prior = owner.get()

  const other = prior.phase === 'saving' && (prior.session !== session || prior.chat !== chat)
  if (prior.phase !== 'idle' && !other) return

  const press = {}
  const mine: Capture = { phase: 'starting', raw, session, chat, press }
  owner.set(mine)
  trouble_set(session, chat, '')

  const opening = () => {
    const now = owner.get()
    return now.phase === 'starting' && now.press === press && still(now.chat) ? now : null
  }
  try {
    let begun: Recording | null = null
    const filled = () => {
      if (begun && recording_of(owner) === begun) full()
    }
    begun = await scope.record(filled, spent, raw)
    if (begun === null) {
      if (opening() !== null) owner.set({ phase: 'idle' })
      return
    }
    const now = opening()
    if (now === null) return begun.cancel()
    owner.set({ phase: 'recording', raw, held: begun, session, chat: now.chat })
  } catch (error) {
    const now = opening()
    if (now !== null) owner.set({ phase: 'idle' })
    if (error instanceof AssertionError) throw error
    if (now === null) return
    trouble_set(now.session, now.chat, error instanceof VoiceError ? error.message : late_text)
  }
}

function recording_pause(owner: Owner, save: () => void) {
  const current = owner.get()

  if (current.phase !== 'recording') return

  if (voice_joins()) return save()

  current.held.pause()
  owner.set({ ...current, phase: 'paused' })
}

const sound_taken = (capture: Capture) =>
  (capture.phase === 'starting' || capture.phase === 'recording') && capture.raw

function recording_release(owner: Owner, save: () => void) {
  const current = owner.get()

  if (current.phase === 'starting' && current.raw) return owner.set({ phase: 'idle' })

  if (current.phase === 'recording' && current.raw) save()
}

function recording_resume(owner: Owner) {
  const current = owner.get()

  if (current.phase !== 'paused') return

  current.held.resume()
  owner.set({ ...current, phase: 'recording' })
}

function recording_discard(owner: Owner) {
  const current = owner.get()

  if (current.phase === 'saving') discarded.add(current.held)
  else recording_of(owner)?.cancel()

  owner.set({ phase: 'idle' })
}

async function recording_kept(owner: Owner, save: () => Promise<Saved>) {
  const current = owner.get()
  if (current.phase !== 'recording' && current.phase !== 'paused') return false
  const { session } = current
  const saved = await save()
  if (!saved.kept) return false
  const slot = slot_get(session, saved.chat)
  try {
    return slot.view.draft.voice?.audio ?? true
  } finally {
    slot_release(slot)
  }
}

function use_recorder(
  { composer, composer_props, listed, viewing, joined, threadless }: ChatProps,
  scope: ChatScope | null,
) {
  const [owner] = useState<Owner>(() => atom<Capture>('chat recorder', { phase: 'idle' }))
  const capture = useValue(owner)
  useEffect(() => page_holds(() => owner.get().phase !== 'idle'), [owner])
  const [dead, dead_set] = useState(false)
  const [waking, waking_set] = useState(false)
  const { session } = composer_props
  const sole = joined?.length === 1 ? member_chat(joined[0]!) : undefined
  const trouble = use_trouble(session, composer.at, threadless === true, sole)
  const stay = use_stays(scope, session, composer.at, listed === true, viewing !== false)
  const listen = useRef<symbol | null>(null)
  const channel = () => (listen.current !== null && stay.stays() ? listen.current : null)
  const recording = () => recording_of(owner)
  const save = () => {
    dead_set(false)
    return recording_save(owner, trouble.set)
  }
  const leave = () => {
    listen.current = null
    if (recording()) void save()
    else if (owner.get().phase === 'starting') owner.set({ phase: 'idle' })
  }
  const start = (spent: Start['spent'], raw = false) => {
    if (!stay.stays()) return
    const origin = composer.at, from = stay.token()
    listen.current = Symbol()
    return recording_start(owner, {
      scope, session, chat: origin, spent, raw, full: () => void save(),
      still: (at) => stay.admits(at, origin, from), trouble_set: trouble.set,
    })
  }
  const release = () => recording_release(owner, () => void save())
  const pause = () => recording_pause(owner, () => void save())
  const resume = () => recording_resume(owner)
  const discard = () => {
    recording_discard(owner)
    dead_set(false)
  }
  const finish = (then: (chat: string | undefined) => void) =>
    recording_finish(owner, save, composer.at, then)

  use_leaving(
    session, composer.at, owner, leave, listed === true || viewing === false, scope, trouble.move,
  )
  use_watched(capture.phase === 'recording', scope, () => {
    dead_set(recording()?.dead() ?? false)
    waking_set(recording()?.waking() ?? false)
  })

  const reload = () => {
    const again = () => window.location.reload()
    if (recording()?.heard()) return void save().then(again)

    discard()
    again()
  }
  const said = trouble.text || (dead ? silent_text : '')
  const mends = { waking: waking && capture.phase === 'recording', reload: dead ? reload : null }
  const acts = {
    recording, sounds: () => sound_taken(owner.get()), start, release, pause, resume, discard,
    finish, keep: () => recording_kept(owner, save), send_in: use_sends(composer.at, composer.send),
  }
  return {
    ...mends, ...acts, capture, said, stays: channel, listening: stay.stays, listen_key: stay.token,
    live: () => recording_live(owner), trouble_set: trouble.set,
  }
}

function use_sends(chat: string | undefined, send: () => void) {
  const sends = useRef(new Map<string | undefined, () => void>())
  sends.current.delete(chat)
  sends.current.set(chat, send)
  if (sends.current.size > 64) sends.current.delete(sends.current.keys().next().value)
  return (at: string | undefined) => sends.current.get(at) ?? send
}

function recording_finish(
  owner: Owner,
  save: () => Promise<Saved>,
  chat: string | undefined,
  then: (chat: string | undefined) => void,
) {
  const current = owner.get()

  if (current.phase === 'saving') {
    return void current.kept.then((saved) => saved.kept && then(saved.chat))
  }

  if (recording_of(owner)) return void save().then((saved) => saved.kept && then(saved.chat))

  if (current.phase === 'starting') owner.set({ phase: 'idle' })

  then(chat)
}

function use_stays(
  scope: ChatScope | null,
  session: string,
  chat: string | undefined,
  listed: boolean,
  shown: boolean,
) {
  const live = useRef({ scope, session, chat, listed, shown, alive: true, generation: 0 })
  if (
    live.current.scope !== scope ||
    live.current.session !== session ||
    live.current.chat !== chat ||
    live.current.listed !== listed ||
    live.current.shown !== shown
  ) {
    live.current.generation += 1
  }
  live.current.scope = scope
  live.current.session = session
  live.current.chat = chat
  live.current.listed = listed
  live.current.shown = shown
  useLayoutEffect(() => {
    live.current.alive = true
    return () => {
      live.current.alive = false
    }
  }, [])
  const current = () =>
    live.current.alive &&
    live.current.shown &&
    !live.current.listed &&
    live.current.scope === scope &&
    live.current.session === session
  return {
    stays: () => current() && live.current.chat === chat,
    admits: (at: string | undefined, origin: string | undefined, from: number) =>
      current() &&
      (live.current.generation === from
        ? live.current.chat === at
        : origin === undefined &&
          live.current.generation === from + 1 &&
          (at === undefined ? live.current.chat !== undefined : live.current.chat === at)),
    token: () => live.current.generation,
  }
}

function use_leaving(
  session: string,
  at: string | undefined,
  owner: Owner,
  leave: () => void,
  listed: boolean,
  scope: ChatScope | null,
  move_trouble: (before: string | undefined, chat: string | undefined) => void,
) {
  const latest = useRef(leave)
  latest.current = leave
  const was = useRef(at)

  useEffect(() => {
    const before = was.current
    was.current = at

    if (before === at) return

    const current = owner.get()

    if (before !== undefined) latest.current()
    else if (current.phase !== 'idle' && current.session === session) {
      const bound = current.phase === 'saving' ? current.place.chat : current.chat
      if (bound === undefined) {
        if (current.phase === 'saving') {
          current.place.chat = at
          save_moved(owner)
        }
        owner.set({ ...current, chat: at })
      }
    }
    if (before === undefined || at === undefined) move_trouble(before, at)
  }, [at, owner, session])
  useEffect(() => {
    if (listed) latest.current()
  }, [listed])
  useEffect(() => {
    const away = () => {
      if (document.visibilityState === 'hidden' && touch_screen()) latest.current()
    }
    const closing = () => latest.current()
    document.addEventListener('visibilitychange', away)
    window.addEventListener('pagehide', closing)
    return () => {
      document.removeEventListener('visibilitychange', away)
      window.removeEventListener('pagehide', closing)
    }
  }, [])
  useLayoutEffect(() => {
    const leaving = latest.current
    return () => leaving()
  }, [session, scope])
}

const voice_joins = () =>
  formats.find((type) => MediaRecorder.isTypeSupported(type))?.startsWith('audio/webm') === true

function voice_shown(
  props: ChatProps,
  capture: Capture,
  waking: boolean,
  ability: VoiceAbility,
) {
  const { composer, composer_props } = props
  const waits = composer.voice
  const joins = !!waits && ability === 'ready' && voice_joins() && voice_continuable(waits)
  const continues = joins && !waits?.raw
  const own =
    capture.phase === 'idle' ? false
    : capture.session === composer_props.session && capture.chat === composer.at
  const here = own && 'held' in capture
  const phase: 'idle' | 'starting' | 'recording' | 'paused' =
    waking ? 'starting'
    : own && (capture.phase === 'starting' || capture.phase === 'recording') ? capture.phase
    : here || continues ? 'paused'
    : 'idle'
  const before = waits ? voice_strip(waits, composer.strip) : null
  const saving = here && capture.phase === 'saving'
  const raw = capture.phase !== 'idle' && capture.raw && own
  return { phase, before, joins, continues, here, saving, raw }
}

function use_holds(
  recorder: ReturnType<typeof use_recorder>,
  waits: ChatProps['composer']['voice'],
  able: boolean,
  idle: boolean,
  joins: boolean,
) {
  const on = use_features()?.hold_record === true
  const listening = recorder.listening
  const listen_key = recorder.listen_key
  const holdable = on && able && listening() && (waits ? !!waits.raw && joins : idle)
  const [locked, locked_set] = useState(false)
  const [away, away_set] = useState(false)
  const pill = useRef<HTMLDivElement>(null)
  const hold = () => {
    if (!listening()) return
    void recorder.start(voice_spent(waits), true)
  }
  const lock = () => locked_set(true)
  const { sounds, release } = recorder
  const sounding = sound_taken(recorder.capture)
  useEffect(() => {
    if (!sounding) locked_set(false)
  }, [sounding])
  const acts = { hold, lock, release, sounds, away_set }
  return { flicks: on, holdable, listen_key, locked, away, pill, sounding, ...acts }
}

function voice_remove(composer: ChatProps['composer']) {
  if (composer.voice) return composer.voice_set(undefined)

  composer.without(() => composer.voice_set(undefined))
}

export function use_voice(props: ChatProps, scope: ChatScope | null) {
  const { composer, composer_props } = props
  const { session } = composer_props
  const ability = useMemo(voice_ability, [])
  useEffect(() => void microphone_permission_read(), [])
  const recorder = use_recorder(props, scope)
  const { capture, recording } = recorder
  const { phase, before, joins, continues, here, saving, raw } = voice_shown(
    props, capture, recorder.waking, ability,
  )
  const blocked = !composer.readable || !composer_props.linked
  const starts =
    (phase === 'idle' && !composer.voice) || (capture.phase !== 'paused' && continues && !saving)
  const press = () => {
    if (ability === 'insecure') return recorder.trouble_set(session, composer.at, insecure_text)

    if (raw) return recorder.release()

    if (capture.phase === 'recording') return recorder.pause()

    if (capture.phase === 'paused') return recorder.resume()

    if (starts) void recorder.start(voice_spent(composer.voice))
  }
  const discard = () => {
    if (!('held' in capture) || here) recorder.discard()

    if (composer.voice) composer.voice_set(undefined)
  }

  const primes = ability === 'ready' && starts && !blocked
  const able = ability === 'ready' && !blocked
  const holds = use_holds(recorder, composer.voice, able, phase === 'idle', joins)
  const controls = { ability, phase, open: phase !== 'idle', press, discard }
  return {
    ...controls,
    raw,
    ...holds,
    capturing: capture.phase !== 'idle' && (capture.phase !== 'saving' || here),
    send: () => recorder.finish((chat) => recorder.send_in(chat)()),
    recording: capture.phase === 'recording',
    ...recording_on(recorder),

    kept_then: (send: (chat: string | undefined) => void) =>
      recorder.finish((chat) => send(chat)),
    primed: primes && scope !== null ? scope.primed : {},
    blocked,
    unsendable: blocked || composer.busy || !!composer.pending,
    held: held_shown(composer, props.threadless).voice,
    sending: composer.busy,

    remove: () => voice_remove(composer),
    bars: () => recording()?.levels.length ?? 0,
    seconds: () => recording()?.seconds() ?? 0,
    strip: () =>
      strip_live(before, recording() ?? (here && 'held' in capture ? capture.held : null)),
    caption: recorder.said,
    reload: recorder.reload,
  }
}

function recording_on(recorder: ReturnType<typeof use_recorder>) {
  const again = (token: symbol | null) => {
    if (token !== null && recorder.stays() === token) {
      void recorder.start(voice_spent(undefined))
    }
  }
  return {
    restart: () => {
      const token = recorder.stays()
      if (token === null || !recorder.live()) return
      recorder.discard()
      again(token)
    },
    close: () => {
      if (recorder.stays() === null || !recorder.live()) return
      recorder.discard()
    },
    keep: recorder.keep,
  }
}

function strip_live(before: VoiceStrip | null, live: Recording | null) {
  const kept = (before?.levels ?? []).map((level) => level / strip_level_max)
  const at = kept.length
  const gaps = before && live ? [...before.pauses, at] : (before?.pauses ?? [])
  return {
    levels: live ? [...kept, ...live.levels] : kept,
    pauses: [...gaps, ...(live?.pauses ?? []).map((pause) => pause + at)],
  }
}

function use_watched(running: boolean, scope: ChatScope | null, read: () => void) {
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    if (!running || scope === null) return

    return scope.every(100, () => latest.current())
  }, [running, scope])
}

const voice_names = {
  idle: 'Record a voice message',
  starting: 'Record a voice message',
  recording: 'Pause recording',
  paused: 'Continue recording',
} as const

const flick_faces = (
  <span className="chat__voice-face" aria-hidden="true">
    {icon_microphone}
    {icon_stop}
  </span>
)

export function VoiceButton({ voice }: { voice: Voice }) {
  const flick = use_voice_flick(voice)
  const faces = voice.holdable || voice.raw || voice.away
  return (
    <Button
      kind="icon"
      ref={flick.button}
      className="chat__voice"
      aria-label={voice.raw ? 'Stop recording' : voice_names[voice.phase]}
      data-open={voice.open}
      data-flicks={voice.flicks || undefined}
      data-sounding={voice.sounding || undefined}
      data-stops={(voice.sounding && voice.locked) || undefined}
      disabled={!voice.raw && (voice.blocked || voice.phase === 'starting')}
      {...flick.props(voice.primed)}
      onClick={(event) => flick.tapped(event) && voice.press()}
    >
      {faces ? flick_faces
      : voice.phase === 'recording' ? icon_pause
      : icon_microphone}
    </Button>
  )
}

export function VoicePill({ voice }: { voice: Voice }) {
  if (!voice.holdable && !voice.raw && !voice.away) return null

  const live = voice.sounding
  const named = live ? { role: 'group', 'aria-label': live_names[voice.phase] } : {}
  return (
    <div ref={voice.pill} className="chat__pill" data-stops={live && voice.locked} {...named}>
      {live && (
        <>
          <LiveWave voice={voice} />
          <Spoken seconds={voice.seconds} />
          {voice.locked && (
            <Button kind="close" aria-label="Discard recording" onClick={voice.discard} />
          )}
        </>
      )}
    </div>
  )
}

function Spoken({ seconds }: { seconds: () => number }) {
  const [, redraw] = useState(0)
  const latest = useRef(seconds)
  latest.current = seconds
  useEffect(() => {
    const timer = window.setInterval(() => redraw(Math.floor(latest.current())), 200)
    return () => window.clearInterval(timer)
  }, [])
  return <time>{spoken_text(seconds())}</time>
}

export function spoken_text(seconds: number): string {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

const bar = (level: number, key: number) => (
  <i key={key} data-quiet={level < 0.06} style={{ height: `${Math.round(level * 100)}%` }} />
)

export function Wave({ peaks }: { peaks: readonly number[] }) {
  return (
    <span className="chat__wave" aria-hidden="true">
      {peaks.map((peak, index) => bar(peak / voice_peak_max, index))}
    </span>
  )
}

const live_bars = 160

function LiveWave({ voice }: { voice: Voice }) {
  const [, redraw] = useState(0)
  const live = voice.phase === 'recording'
  const latest = useRef(voice.bars)
  latest.current = voice.bars

  useEffect(() => {
    if (!live) return

    let [drawn, frame] = [-1, 0]
    const look = () => {
      const bars = latest.current()

      if (bars !== drawn) redraw((n) => n + 1)

      drawn = bars
      frame = requestAnimationFrame(look)
    }
    look()
    return () => cancelAnimationFrame(frame)
  }, [live])

  const strip = voice.strip()
  const { levels } = strip
  const pauses = new Set(strip.pauses)
  const first = Math.max(0, levels.length - live_bars)
  const waiting = Array.from({ length: Math.max(0, live_bars - levels.length) }, (_, index) =>
    bar(0, -1 - index),
  )
  return (
    <span
      className="chat__wave"
      data-live="true"
      data-paused={voice.phase === 'paused'}
      aria-hidden="true"
    >
      {waiting}
      {levels.slice(first).flatMap((level, index) => {
        const at = first + index
        const gap = pauses.has(at) && at > first
        return gap ? [<b key={`p${at}`} />, bar(level, at)] : [bar(level, at)]
      })}
      {live && <em />}
    </span>
  )
}

const flat = Array.from({ length: voice_peaks_max }, () => 0)

export function VoiceTake({ voice }: { voice: Voice }) {
  const held = voice.held
  const live = voice.open && !voice.raw
  return (
    <Fold open={live || !!held}>
      <Grow stands>
        {live ? <VoiceLive voice={voice} /> : held && <VoiceHeld voice={voice} held={held} />}
      </Grow>
    </Fold>
  )
}

type HeldProps = { voice: Voice; held: NonNullable<Voice['held']> }

function VoiceHeld({ voice, held }: HeldProps) {
  return (
    <div className="chat__take" role="group" aria-label="Voice message">
      <Wave peaks={held.peaks ?? flat} />
      <Button
        kind="close"
        className="chat__take-remove"
        aria-label="Remove voice message"
        disabled={voice.sending}
        onClick={voice.remove}
      />
    </div>
  )
}

const live_names = {
  idle: 'Recording',
  starting: 'Starting to record',
  recording: 'Recording',
  paused: 'Recording paused',
} as const

const words_shown_max = 140

function words_newest(words: string): string {
  if (words.length <= words_shown_max) return words

  const tail = words.slice(-words_shown_max)
  return `…${tail.slice(tail.indexOf(' ') + 1)}`
}

function VoiceLive({ voice }: { voice: Voice }) {
  const paused = voice.phase === 'paused'
  const words = use_queue_words()
  return (
    <div
      className="chat__take"
      role="group"
      aria-label={live_names[voice.phase]}
      data-paused={paused}
    >
      {words ?
        <p className="chat__take-words">{words_newest(words)}</p>
      : <LiveWave voice={voice} />}
      <Button
        kind="close"
        className="chat__take-remove"
        aria-label="Discard recording"
        onClick={voice.discard}
      />
    </div>
  )
}
