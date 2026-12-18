// Recording what the person says, with the browser's own recorder. A page may use the
// microphone only where the browser calls it secure: on the Mac itself, or over https. The
// recording is kept as the browser wrote it, bounded in length and in bytes. Its sound also
// goes to the board a second at a time as it is recorded, so the agent's ear can hear it
// before it is sent (`server/voice_early.ts`); the message is the whole of it, sent once. It
// may be paused and gone on with: every part is the one recording, and only the time spoken
// counts toward its length.

import type { PointerEvent } from 'react'
import {
  levels_per_second,
  voice_bits_per_second,
  voice_bytes_max,
  voice_container,
  voice_draft_valid,
  voice_peaks,
  voice_seconds_max,
  type VoiceDraft,
} from '../shared/chat_voice'
import { assert } from '../shared/assert'
import type { Time, TimerHandle } from '../shared/time'
import { piece_bytes_max } from '../shared/take'
import { board_query } from '../shared/board_session'
import { whiteboard_path } from '../shared/whiteboard'
import { ear } from './auto_ear'
import { page_write, reply_unused } from './page_generation'
import { base64_bytes, bytes_base64 } from './picture_attach'
import {
  hearing_deaf,
  hearing_deafened,
  hearing_none,
  hearing_silent,
  hearing_tick,
  levels_beside,
  samples_peak,
} from './voice_heard'
import { microphone_healing, plain_wanted, type HealTimers, type Turns } from './microphone_heal'
import { voice_healed, voice_report } from './voice_report'
import { webm_join } from './webm_join'

export type Stop = () => void
const noop: Stop = () => undefined

export const browser_time: Time = {
  now_ms: () => performance.now(),
  timeout_set: (callback, delay_ms) =>
    window.setTimeout(callback, delay_ms) as unknown as TimerHandle,
  timeout_clear: (handle) =>
    window.clearTimeout(handle as unknown as ReturnType<typeof window.setTimeout>),
}

export type Lifetime = {
  readonly signal: AbortSignal
  readonly phase: 'live' | 'paused' | 'closed'
  now_ms(): number
  after(ms: number, run: () => void): Stop
  every(ms: number, run: () => void): Stop
  on_end(run: Stop): Stop
  on_resume(run: () => void): Stop
  on_close(run: Stop): Stop
  pause(): void
  resume(): void
  close(): void
}

function timer_after(time: Time, sig: AbortSignal, ends: Set<Stop>, ms: number, run: () => void) {
  let active = true
  const stop = () => {
    if (!active) return
    active = false
    ends.delete(stop)
    time.timeout_clear(handle)
  }
  const handle = time.timeout_set(() => {
    if (!active || sig.aborted) return
    active = false
    ends.delete(stop)
    run()
  }, ms)
  ends.add(stop)
  return stop
}

function timer_every(time: Time, sig: AbortSignal, ends: Set<Stop>, ms: number, run: () => void) {
  let active = true
  let handle: TimerHandle
  const schedule = () => {
    handle = time.timeout_set(fire, ms)
  }
  const fire = () => {
    if (!active || sig.aborted) return
    run()
    if (active && !sig.aborted) schedule()
  }
  const stop = () => {
    if (!active) return
    active = false
    ends.delete(stop)
    time.timeout_clear(handle)
  }
  schedule()
  ends.add(stop)
  return stop
}

const drain = (set: Set<Stop>) => {
  for (const run of [...set]) {
    set.delete(run)
    run()
  }
}

export function lifetime_create(time: Time): Lifetime {
  let phase: 'live' | 'paused' | 'closed' = 'live'
  let controller = new AbortController()
  const ends = new Set<Stop>()
  const resumes = new Set<() => void>()
  const closes = new Set<Stop>()
  return {
    get signal() { return controller.signal },
    get phase() { return phase },
    now_ms: () => time.now_ms(),
    after: (ms, run) =>
      phase === 'live' ? timer_after(time, controller.signal, ends, ms, run) : noop,
    every: (ms, run) =>
      phase === 'live' ? timer_every(time, controller.signal, ends, ms, run) : noop,
    on_end: (run) => {
      if (phase !== 'live') return noop
      ends.add(run)
      return () => void ends.delete(run)
    },
    on_resume: (run) => {
      if (phase === 'closed') return noop
      resumes.add(run)
      return () => void resumes.delete(run)
    },
    on_close: (run) => {
      if (phase === 'closed') return noop
      closes.add(run)
      return () => void closes.delete(run)
    },
    pause() {
      if (phase !== 'live') return
      phase = 'paused'
      controller.abort()
      drain(ends)
    },
    resume() {
      if (phase !== 'paused') return
      phase = 'live'
      controller = new AbortController()
      for (const run of [...resumes]) {
        if (phase !== 'live') break
        run()
      }
    },
    close() {
      if (phase === 'closed') return
      const live = phase === 'live'
      phase = 'closed'
      if (live) controller.abort()
      drain(ends)
      drain(closes)
      resumes.clear()
    },
  }
}

export type TapEar = (stream: MediaStream, live: () => boolean, levels: readonly number[]) => Stop

const window_timers: HealTimers = {
  now_ms: () => browser_time.now_ms(),
  after: (ms, run) => {
    const id = browser_time.timeout_set(run, ms)
    return () => browser_time.timeout_clear(id)
  },
  every: (ms, run) => {
    const id = window.setInterval(run, ms)
    return () => window.clearInterval(id)
  },
}

// Written for the person recording: each says what to do next.
export class VoiceError extends Error {}

const opus = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
export const formats = [...opus, 'audio/webm']

// Whether this page can record here: it can, it could over a secure link, or it cannot.
export type VoiceAbility = 'ready' | 'insecure' | 'none'

export function voice_ability(): VoiceAbility {
  if (!window.isSecureContext) return 'insecure'

  const recorder = typeof MediaRecorder !== 'undefined'
  const format = recorder && formats.some((type) => MediaRecorder.isTypeSupported(type))
  return format && navigator.mediaDevices?.getUserMedia !== undefined ? 'ready' : 'none'
}

export type Recording = {
  // How loud it has been so far, each from 0 to 1, twenty to the second. It grows as the
  // person speaks, for drawing; it is empty where the browser cannot measure.
  levels: readonly number[]

  // Where in `levels` the person paused and went on.
  pauses: readonly number[]

  // How long has been said so far, not counting pauses.
  seconds: () => number

  // Whether the microphone has given nothing at all for a while, and nothing is left to try.
  dead: () => boolean

  // Whether a silent microphone has made way for another, not heard yet.
  waking: () => boolean

  // Whether anything has been heard.
  heard: () => boolean

  // The recording it goes on from, which the board hears before it.
  readonly after: string | undefined

  // Holds the recording where it is, and goes on with it.
  pause: () => void
  resume: () => void

  // Ends the recording and gives what was said.
  finish: () => Promise<VoiceDraft>

  // Ends it and keeps nothing.
  cancel: () => void
}

export { levels_per_second }

// A device can hand over a microphone whose sound the page cannot hear. Its sound is not quiet
// but nought, which no open microphone gives for long. An iPhone back from another app, and an
// iPad on a page open for hours, gave the page's sound context only zeroes until the page was
// loaded again, from a microphone the browser's recorder heard plainly (2026-12-13, told by the
// phone's own report, `voice_report.ts`). So the recording takes the microphone's own track,
// and the context only measures it. Where the context hears nothing, the levels come at once from
// the browser's own reading, or from the recorder alone, until the context hears again
// (`voice_heard.ts`).
// Where neither hears for three seconds, the microphone gives no sound, and the person is told.
export const silent_text = 'The microphone gives no sound.'
export const dead_text = `${silent_text} Start again, or reload if it stays silent.`

// A microphone for a recording, which mends itself while it goes (`microphone_heal.ts`).
export function microphone_mending(
  session: string,
  held: Held,
  live: () => boolean,
  ended: () => void,
  turns: Turns,
  timers: HealTimers = window_timers,
  open: (plain: boolean) => Promise<Held | null> = microphone_held,
  tap_ear?: TapEar,
) {
  const healed = voice_healed
  const tap = tap_ear ?? ((stream, on, levels) => ear.tap(stream, on, levels, session))
  return microphone_healing(
    held,
    {
      ...turns,
      live,
      ended,
      healed,
      open,
      listen: (stream, on, done, levels) => meter(session, stream, on, done, levels, timers, tap),
    },
    timers,
  )
}

function audio_context(): typeof AudioContext | undefined {
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  )
}

// The context hears the track into an analyser, which a destination keeps running.
function context_listening(stream: MediaStream, Context: typeof AudioContext) {
  const context = new Context()
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  context.createMediaStreamSource(stream).connect(analyser)
  analyser.connect(context.createMediaStreamDestination())
  void context.resume()
  const wave = new Float32Array(analyser.fftSize)

  // The loudest sample just now, or null while the context does not run.
  const peak = () => {
    if (context.state !== 'running') return null

    analyser.getFloatTimeDomainData(wave)
    return samples_peak(wave)
  }
  return { context, peak }
}

// Whether the last recording's context was deaf. It stays so for recordings on end, an hour on
// 2026-12-16, so the next listens beside it from the first, without waiting to find out.
let deaf_last = false

function meter_sampler(
  stream: MediaStream,
  live: () => boolean,
  levels: number[],
  context: AudioContext,
  peak: () => number | null,
) {
  let hearing = deaf_last ? hearing_deafened : hearing_none
  let beside = deaf_last ? levels_beside(stream, live) : null
  let ever = false
  const tick = () => {
    if (!live()) return

    const loudest = peak()

    // A context that does not run says nothing, and is asked to run as each wait begins.
    if (loudest === null && hearing.deaf === 0) void context.resume()

    const was_silent = hearing_silent(hearing)
    beside?.tick()
    hearing = hearing_tick(hearing, loudest, beside?.heard() ?? false, document.hidden)

    deaf_last = hearing_deaf(hearing)
    ever ||= hearing.unheard === 0 && !document.hidden

    if (deaf_last) {
      beside ??= levels_beside(stream, live)
      levels.push(beside.level())
    } else {
      beside?.stop()
      beside = null

      if (loudest !== null) levels.push(Math.sqrt(Math.min(1, loudest)))
    }

    // Silent the first time, the Mac is told.
    if (hearing_silent(hearing) && !was_silent) void voice_report(stream, context)
  }
  return {
    tick,
    stop: () => beside?.stop(),
    dead: () => hearing_silent(hearing),
    // How long nothing at all has been heard, and whether anything ever was.
    hearing: () => ({ unheard_ms: (hearing.unheard * 1000) / levels_per_second, ever }),
  }
}

export function meter(
  session: string,
  stream: MediaStream,
  live: () => boolean,
  ended: () => void,
  levels: number[],
  timers: HealTimers = window_timers,
  tap_ear: TapEar = (s, l, lv) => ear.tap(s, l, lv, session),
) {
  const tracks = stream.getAudioTracks()
  for (const track of tracks) track.addEventListener('ended', ended)
  const let_go = () => {
    for (const track of tracks) track.removeEventListener('ended', ended)
    stream_stop(stream)
  }
  const Context = audio_context()

  if (Context === undefined) {
    const hearing = () => ({ unheard_ms: 0, ever: true })
    return {
      stream, levels, pause: noop, resume: noop, stop: let_go, dead: () => false, hearing,
    }
  }

  const { context, peak } = context_listening(stream, Context)
  const untap = tap_ear(stream, live, levels)
  const sampled = meter_sampler(stream, live, levels, context, peak)
  let stopped = false
  let stop_timer = timers.every(1000 / levels_per_second, sampled.tick)
  const pause = () => {
    stop_timer()
    stop_timer = noop
  }
  const resume = () => {
    if (stopped || stop_timer !== noop) return
    stop_timer = timers.every(1000 / levels_per_second, sampled.tick)
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    stop_timer()
    stop_timer = noop
    untap()
    sampled.stop()
    let_go()
    void context.close()
  }
  return {
    stream, levels, pause, resume, stop, dead: sampled.dead, hearing: sampled.hearing,
  }
}

// An iPad gives no microphone to a page that has said it only plays sound, as a script's tone
// makes this page say (`script_tones.ts`). While recording the page says it does both, so a
// tone cannot take the microphone away; afterwards it says nothing, and the next tone speaks
// for itself. Returns the way back. One microphone may be let go while the next is already
// recording, as when a press slides off its button and comes again: only the last says nothing.
let sessions = 0

function session_record(): () => void {
  const session = (navigator as { audioSession?: { type: string } }).audioSession

  if (session === undefined) return noop

  let held = true
  sessions += 1
  session.type = 'play-and-record'
  return () => {
    if (!held) return
    held = false
    sessions -= 1

    if (sessions === 0) session.type = 'auto'
  }
}

// Whether asking for the microphone would show the person nothing: this page has had it, or
// its browser says it is allowed. No answer from an earlier load counts: an iPad keeps none for
// a board saved to the Home Screen, nor may Chrome there, and a page that went by one asked the
// person each time it was opened, as soon as the chat was, before anything was pressed. Where
// the browser may ask, nothing is opened before the press is a click; the browser asks then,
// and the recording starts with the answer.
let opened = false
let permission: PermissionStatus | null = null

export const microphone_access = () =>
  opened || permission?.state === 'granted' ? 'granted' : 'ask'

// Asks the browser once how it stands. One that cannot say is taken not to allow it.
export async function microphone_permission_read(): Promise<void> {
  if (permission !== null || voice_ability() !== 'ready') return

  const name = 'microphone' as PermissionName
  permission = (await navigator.permissions?.query({ name }).catch(() => null)) ?? null
}

// An iPad may never answer a page that asks for the microphone before the page is on screen
// again, as the chat does the moment it is shown: a press waited on that answer for good, and
// the button stayed off until the page was loaded again. Where the person is asked nothing, an
// answer is waited for this long; one that comes later is closed.
export const opening_ms_max = 3000
export const late_text = 'The microphone did not start. Press again.'

export const stream_stop = (stream: MediaStream) => {
  for (const track of stream.getTracks()) track.stop()
}

function until_abort<T>(promise: Promise<T>, sig: AbortSignal): Promise<T | null> {
  if (sig.aborted) return Promise.resolve(null)
  return new Promise<T | null>((resolve, reject) => {
    let settled = false
    const on_abort = () => {
      if (settled) return
      settled = true
      resolve(null)
    }
    sig.addEventListener('abort', on_abort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        sig.removeEventListener('abort', on_abort)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        sig.removeEventListener('abort', on_abort)
        reject(error)
      },
    )
  })
}

function in_time(
  asked: Promise<MediaStream>,
  time: Time,
  sig?: AbortSignal,
): Promise<MediaStream | null> {
  if (sig?.aborted) return Promise.resolve(null)
  let timer: TimerHandle | null = null
  let settled = false
  let done!: (value: null) => void
  const late = new Promise<null>((resolve) => {
    done = resolve
  })
  const clear = () => {
    if (timer !== null) {
      time.timeout_clear(timer)
      timer = null
    }
    sig?.removeEventListener('abort', stop)
  }
  const stop = () => {
    if (settled) return
    settled = true
    clear()
    done(null)
  }
  timer = time.timeout_set(stop, opening_ms_max)
  sig?.addEventListener('abort', stop, { once: true })
  return Promise.race([asked, late]).finally(() => {
    settled = true
    clear()
  })
}

async function microphone(
  plain: boolean,
  time: Time,
  sig?: AbortSignal,
): Promise<MediaStream | null> {
  if (sig?.aborted) return null

  const granted = microphone_access() === 'granted'
  const audio = plain ? { echoCancellation: false } : true
  const asked = navigator.mediaDevices.getUserMedia({ audio })

  try {
    const raced =
      granted ? in_time(asked, time, sig)
      : sig ? until_abort(asked, sig)
      : asked
    const stream = await raced

    if (sig?.aborted) {
      if (stream !== null) stream_stop(stream)
      else asked.then(stream_stop, () => undefined)
      return null
    }

    if (stream === null) {
      asked.then(stream_stop, () => undefined)
      throw new VoiceError(late_text)
    }

    opened = true
    return stream
  } catch (error) {
    if (sig?.aborted) return null
    if (error instanceof VoiceError) throw error

    const name = error instanceof DOMException ? error.name : ''

    if (name === 'NotFoundError') throw new VoiceError('No microphone found on this device.')

    if (name === 'NotAllowedError' || name === 'SecurityError') {
      opened = false
      throw new VoiceError('Allow the microphone for this page, then record again.')
    }

    // Allowed, and still not given: something else holds it, or the device refused.
    throw new VoiceError('The microphone did not start. Close what else uses it and try again.')
  }
}

export type Held = { readonly stream: MediaStream; readonly session_back: () => void }

export async function microphone_open(
  plain = plain_wanted(),
  time: Time = browser_time,
  sig?: AbortSignal,
): Promise<Held | null> {
  if (sig?.aborted) return null

  const session_back = session_record()

  try {
    const stream = await microphone(plain, time, sig)
    if (stream === null) {
      session_back()
      return null
    }
    return { stream, session_back }
  } catch (error) {
    session_back()
    throw error
  }
}

// The microphone, with the way back to what the page said of its sound before, which a
// recording that is done with it takes.
export async function microphone_held(
  plain = plain_wanted(),
  time: Time = browser_time,
): Promise<Held> {
  const held = await microphone_open(plain, time)
  assert(held !== null, 'an uncanceled microphone request opens or throws')
  return held
}

// A press is felt before it is a click. The microphone is asked for as the finger or the
// Pencil comes down on a button that records, so it is open, or nearly, by the time the
// press is a press. One is primed at a time; the recording that starts takes it over, and
// one that no recording takes is closed: when the press is cancelled or leaves its button,
// or after a moment with no start. Where the browser would first ask the person, nothing is
// primed: its question would take the press away.
export const primed_ms_max = 4000

// A press that has lifted is a click at once or never. A finger may lift a little off its
// button and still click it, since the browser aims the click where the finger came down:
// the click takes the microphone, and a press that was no click lets it go a moment later.
export const lifted_ms = 500
type Prime =
  | { phase: 'cold' }
  | { phase: 'opening' | 'warm'; opening: Promise<Held>; timer: number }
let primed: Prime = { phase: 'cold' }

// Nothing is open before a press comes down. From 2026-12-07 to 17 an open chat on a touch screen
// held a microphone for its next press, which hid the second an iPad may take to open one; its
// light stayed on, and people shown the board thought that they were being recorded.
export const held_release = ({ stream, session_back }: Held) => {
  stream_stop(stream)
  session_back()
}

export function microphone_prime(): void {
  if (primed.phase !== 'cold' || voice_ability() !== 'ready' || microphone_access() !== 'granted') {
    return
  }

  const opening = microphone_held()
  const timer = window.setTimeout(microphone_unprime, primed_ms_max)
  const mine: Prime = { phase: 'opening', opening, timer }
  primed = mine

  // A press may take this promise, or leave it, before the browser replies.
  void opening.then(
    () => {
      if (primed === mine) mine.phase = 'warm'
    },
    () => {
      if (primed === mine) prime_take()
    },
  )
}

function microphone_lifted(): void {
  if (primed.phase === 'cold') return
  window.clearTimeout(primed.timer)
  primed.timer = window.setTimeout(microphone_unprime, lifted_ms)
}

// Taking ownership always disarms the timeout. A late reply now belongs
// to the recording or cleanup that took it, even after another press.
function prime_take(): Promise<Held> | null {
  if (primed.phase === 'cold') return null
  const taken = primed
  primed = { phase: 'cold' }
  window.clearTimeout(taken.timer)
  return taken.opening
}

export function microphone_unprime(): void {
  void prime_take()?.then(held_release, () => undefined)
}

// The microphone for a recording that is starting: the one its press primed, or a new one.
// One primed may since have been taken from the page: ended, or muted, as an iPad mutes it
// for Siri, dictation, a call or another tab, and may never give it back. One that never
// opened, as when it was asked for before the page was on screen, is asked for again by the
// press. In each a new one opens.
export const sounding = ({ stream }: Held) =>
  stream.getAudioTracks().some((track) => track.readyState === 'live' && !track.muted)

export function microphone_taken(): Promise<Held> {
  const taken = prime_take()
  if (taken === null) return microphone_held()

  return taken.then((held) => {
    if (sounding(held)) return held
    held_release(held)
    return prime_take() ?? microphone_held()
  }, () => microphone_held())
}

export type PrimeEvents = {
  readonly onPointerDown: () => void
  readonly onPointerLeave: (event: PointerEvent) => void
  readonly onPointerUp: () => void
  readonly onPointerCancel: () => void
}

// On a button whose press starts a recording. By touch a browser says the pointer has left
// as the finger lifts, before it says click: only a pointer still pressed has left its button.
// Where it lifts is no guide to whether it clicks (`lifted_ms`).
export const prime_events: PrimeEvents = {
  onPointerDown: microphone_prime,
  onPointerLeave: ({ buttons }: PointerEvent) => {
    if (buttons !== 0) microphone_unprime()
  },
  onPointerUp: microphone_lifted,
  onPointerCancel: microphone_unprime,
} as const

// Sound as it was recorded, in parts small enough to send.
const blobs_split = (blobs: readonly Blob[]) =>
  blobs.flatMap((blob) => {
    const count = Math.ceil(blob.size / piece_bytes_max)
    const at = (n: number) => n * piece_bytes_max
    return Array.from({ length: count }, (_, n) => blob.slice(at(n), at(n + 1)))
  })

// The recording's sound, sent to the board piece by piece as it is recorded, in order and one
// at a time. A piece the board does not take ends the sending: the message is then heard
// whole once it is sent, as it always could be.
function voice_early(
  session: string,
  before: () => readonly Blob[],
  after: (ms: number, run: () => void) => Stop,
  signal: AbortSignal,
) {
  const draft = crypto.randomUUID()
  const url = `${whiteboard_path}voice/early?${board_query(session)}`
  let count = 0
  let phase: 'empty' | 'posting' | 'stored' | 'broken' = 'empty'
  let chain = Promise.resolve()
  const send = async (blob: Blob, n: number) => {
    if (phase === 'broken' || signal.aborted) return

    const audio = bytes_base64(new Uint8Array(await blob.arrayBuffer()))
    if (signal.aborted) return

    const controller = new AbortController()
    const stop_wait = after(5000, () => controller.abort())
    const on_abort = () => controller.abort()
    signal.addEventListener('abort', on_abort, { once: true })
    const response = await page_write(url, {
      method: 'POST',
      body: JSON.stringify({ draft, n, audio }),
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    }).catch(() => null)
    stop_wait()
    signal.removeEventListener('abort', on_abort)
    if (response !== null) reply_unused(response)
    if (!response?.ok) phase = 'broken'
    else if (n + 1 === count) phase = 'stored'
  }
  const post = (blob: Blob) => {
    phase = 'posting'
    const n = count++
    chain = chain.then(() => send(blob, n))
  }
  return {
    add(blob: Blob) {
      if (phase === 'broken' || signal.aborted || blob.size === 0 || blob.size > piece_bytes_max) {
        return
      }

      if (phase === 'empty') blobs_split(before()).forEach(post)

      post(blob)
    },
    // The draft a message names, when the board has had some of it.
    named: () => phase === 'stored' || phase === 'posting' ? draft : undefined,
  }
}

// What each microphone of a recording gave, as one. Should they not join, the longest is kept.
async function pieces_joined(pieces: readonly (readonly Blob[])[]) {
  const read = pieces.map(async (parts) => new Uint8Array(await new Blob([...parts]).arrayBuffer()))
  const files = (await Promise.all(read)).filter((file) => file.length > 0)
  const longer = (a: Uint8Array, b: Uint8Array) => (b.length > a.length ? b : a)
  const longest = files.reduce(longer, new Uint8Array())
  const joined = files.length > 1 ? webm_join(files) : longest
  return { data: joined ?? longest, whole: joined !== null }
}

// What was recorded, as the draft a message carries, or why it cannot be one.
async function voice_draft(
  session: string,
  pieces: readonly (readonly Blob[])[],
  seconds: number,
  levels: number[],
  early: string | undefined,
) {
  const { data, whole } = await pieces_joined(pieces)
  const type = voice_container(data)

  if (type === null || data.length === 0) throw new VoiceError('Nothing was recorded. Try again.')

  if (data.length > voice_bytes_max) {
    throw new VoiceError('This recording is too long to send. Record a shorter one.')
  }

  const length = Math.min(Math.max(seconds, 0.1), voice_seconds_max)
  const drawn = levels.length > 0 && { peaks: voice_peaks(levels) }
  const heard = whole && early !== undefined && { early }
  const draft = { session, type, seconds: length, audio: bytes_base64(data), ...drawn, ...heard }

  if (!voice_draft_valid(draft, session)) throw new VoiceError('Cannot send this recording.')

  return draft as VoiceDraft
}

// Time spoken: it runs while the recording is live and stands still while it is paused.
function spoken_clock(now_ms: () => number) {
  let spoken_ms = 0
  let live_since_ms: number | null = now_ms()
  const said_ms = () =>
    spoken_ms + (live_since_ms === null ? 0 : now_ms() - live_since_ms)
  return {
    said_ms,
    live: () => live_since_ms !== null,
    hold() {
      spoken_ms = said_ms()
      live_since_ms = null
    },
    go() {
      live_since_ms = now_ms()
    },
    // Held, at an earlier time: what was recorded since is not kept.
    back(to_ms: number) {
      spoken_ms = to_ms
      live_since_ms = null
    },
  }
}

// What one microphone gives, recorded: a recording is one of these, and another for each
// microphone that had to make way.
type Piece = {
  readonly recorder: MediaRecorder
  readonly parts: Blob[]
  readonly ended: Promise<void>

  // The time said and the bars drawn before it.
  readonly from_ms: number
  readonly from: number
}

const piece_stop = ({ recorder }: Piece) => {
  if (recorder.state !== 'inactive') recorder.stop()
}

// The recorder can emit one last slice after stop(). Finish owns that
// slice until validation. Cancel cuts off the handler before release.
function recorder_end(
  pieces: readonly Piece[],
  release: () => void,
  draft: (seconds: number) => Promise<VoiceDraft>,
  said_ms: () => number,
) {
  type End =
    | { phase: 'capturing' | 'cancelled' }
    | { phase: 'closing'; result: Promise<VoiceDraft> }
  let state: End = { phase: 'capturing' }
  const stop = () => {
    pieces.forEach(piece_stop)
    release()
  }
  const finish = async () => {
    if (state.phase === 'closing') return state.result
    assert(state.phase === 'capturing', 'a discarded recording cannot become a draft')
    const seconds = Math.round(said_ms() / 100) / 10
    const result = Promise.all(pieces.map(({ ended }) => ended)).then(() => draft(seconds))
    state = { phase: 'closing', result }
    stop()
    return result
  }
  const cancel = () => {
    if (state.phase !== 'capturing') return
    state = { phase: 'cancelled' }
    for (const { recorder } of pieces) recorder.ondataavailable = null
    stop()
  }
  return { finish, cancel }
}

// What the recording that this one goes on from already holds, and its sound.
export type VoiceSpent = {
  readonly seconds: number
  readonly bytes: number
  readonly audio?: string
}

const nothing_spent: VoiceSpent = { seconds: 0, bytes: 0 }

// What each microphone in turn gives, recorded. `full` is called when the sizes have come to what
// is left for this recording.
function pieces_recorder(
  { session, format, clock, after, signal }: {
    session: string
    format: string
    clock: ReturnType<typeof spoken_clock>
    after: (ms: number, run: () => void) => Stop
    signal: AbortSignal
  },
  spent: VoiceSpent,
  full: () => void,
) {
  const options = { mimeType: format, audioBitsPerSecond: voice_bits_per_second }
  const pieces: Piece[] = []

  // The board hears all of it as it is made, one microphone's file after another, and before
  // them the recording this one goes on from: the ear reads them as one (`tools/hear.py`).
  const before = () => {
    const prior = spent.audio === undefined ? [] : [new Blob([base64_bytes(spent.audio)])]
    return [...prior, ...pieces.flatMap((piece) => piece.parts)]
  }
  let early: ReturnType<typeof voice_early> | null = null
  const begin = (stream: MediaStream, from: number) => {
    const recorder = new MediaRecorder(stream, options)
    const ended = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
    const parts: Blob[] = []
    const heard = (early ??= voice_early(session, before, after, signal))
    pieces.push({ recorder, parts, ended, from_ms: clock.said_ms(), from })
    recorder.ondataavailable = (event) => {
      // Before it is kept: what is kept already goes ahead of it.
      heard.add(event.data)
      parts.push(event.data)
      const bytes = pieces.flatMap((piece) => piece.parts).reduce((sum, { size }) => sum + size, 0)

      // Stop while what is recorded still fits, with a second's worth to spare.
      if (bytes > voice_bytes_max - spent.bytes - 2 * (voice_bits_per_second / 8)) full()
    }
    recorder.start(1000)
  }

  // Its microphone makes way. One that heard nothing leaves neither sound, bars nor time.
  const away = (heard: boolean, levels: number[]) => {
    const piece = pieces.at(-1)!
    clock.hold()

    if (!heard) {
      pieces.pop()
      piece.recorder.ondataavailable = null
      early = null
      clock.back(piece.from_ms)
      levels.length = piece.from
    }

    piece_stop(piece)
  }

  // Only these are joined; another kind goes on with a second while the first is worth nothing.
  const able = (heard: boolean) =>
    format.startsWith('audio/webm') || (!heard && pieces.length === 1)
  return { pieces, begin, away, able, early: () => early?.named() }
}

// Holds the recording and goes on with it. Paused as one microphone made way for another, the
// next waits until the person goes on.
function pieces_pausing(
  { pieces, begin }: ReturnType<typeof pieces_recorder>,
  clock: ReturnType<typeof spoken_clock>,
  levels: () => readonly number[],
) {
  const pauses: number[] = []
  let paused = false
  let waits: MediaStream | null = null
  const back = (stream: MediaStream) => {
    if (paused) return void (waits = stream)

    clock.go()
    begin(stream, levels().length)
  }
  const pause = () => {
    if (paused) return

    paused = true
    pauses.push(levels().length)

    if (!clock.live()) return

    clock.hold()
    pieces.at(-1)?.recorder.pause()
  }
  const resume = () => {
    if (!paused) return

    paused = false
    const stream = waits
    waits = null

    if (stream) return back(stream)

    const recorder = pieces.at(-1)?.recorder

    if (recorder?.state !== 'paused') return

    clock.go()
    recorder.resume()
  }
  return { pauses, back, pause, resume, paused: () => paused }
}

export type RecordHost = {
  readonly signal: AbortSignal
  readonly timers: HealTimers
  take_microphone(): Promise<Held | null>
  open_microphone(plain: boolean): Promise<Held | null>
  unprime(): void
  tap_ear: TapEar
  on_end(run: Stop): Stop
}

function recording_build(
  session: string,
  format: string,
  held: Held,
  spent: VoiceSpent,
  full: () => void,
  host: RecordHost,
): Recording {
  const { signal, timers } = host
  const clock = spoken_clock(() => timers.now_ms())
  const { said_ms } = clock
  const taped = pieces_recorder(
    { session, format, clock, after: timers.after, signal }, spent, full,
  )
  const { pieces } = taped
  const pausing = pieces_pausing(taped, clock, () => input.levels)
  const turns = {
    able: taped.able,
    away: (heard: boolean) => taped.away(heard, input.levels),
    back: pausing.back,
    paused: pausing.paused,
  }
  const input = microphone_mending(
    session, held, clock.live, full, turns, timers, host.open_microphone, host.tap_ear,
  )
  taped.begin(held.stream, 0)
  let stop_limit: Stop = noop
  const limit_start = () => {
    stop_limit = timers.every(250, () => {
      if (said_ms() >= (voice_seconds_max - spent.seconds) * 1000) full()
    })
  }
  limit_start()
  let released = false
  const release = () => {
    if (released) return
    released = true
    unhook()
    stop_limit()
    stop_limit = noop
    input.stop()
  }
  const draft = (seconds: number) =>
    voice_draft(session, pieces.map((piece) => piece.parts), seconds, input.levels, taped.early())
  const { finish, cancel } = recorder_end(pieces, release, draft, said_ms)
  const unhook = host.on_end(cancel)
  const pause = () => {
    pausing.pause()
    stop_limit()
    stop_limit = noop
    input.pause()
  }
  const resume = () => {
    if (signal.aborted || released) return
    pausing.resume()
    if (stop_limit === noop) limit_start()
    input.resume()
  }
  const seconds = () => said_ms() / 1000
  const heard = () => pieces.length > 1 || input.heard()
  const { levels, dead, waking } = input
  return {
    levels, pauses: pausing.pauses, seconds, dead, waking, heard,
    after: spent.audio, pause, resume, finish, cancel,
  }
}

export async function record_in_scope(
  session: string,
  full: () => void,
  host: RecordHost,
  spent: VoiceSpent = nothing_spent,
): Promise<Recording | null> {
  const { signal } = host
  if (signal.aborted) return null

  const format = formats.find((type) => MediaRecorder.isTypeSupported(type))
  if (format === undefined) {
    host.unprime()
    throw new VoiceError('This browser cannot record.')
  }

  const held = await host.take_microphone()
  if (held === null) return null
  if (signal.aborted) {
    held_release(held)
    return null
  }
  return recording_build(session, format, held, spent, full, host)
}

// Starts recording. `full` is called when the recording has reached its length or size, for
// its holder to finish it. `spent` is what the recording it goes on from already holds.
export async function voice_record(
  session: string,
  full: () => void,
  spent: VoiceSpent = nothing_spent,
): Promise<Recording> {
  const life = lifetime_create(browser_time)
  const timers = { now_ms: life.now_ms, after: life.after, every: life.every }
  try {
    const recording = await record_in_scope(
      session,
      full,
      {
        signal: life.signal,
        timers,
        take_microphone: () => microphone_taken(),
        open_microphone: (plain) => microphone_open(plain, browser_time, life.signal),
        unprime: microphone_unprime,
        tap_ear: (stream, live, levels) => ear.tap(stream, live, levels, session),
        on_end: life.on_end,
      },
      spent,
    )
    assert(recording !== null, 'a fresh recording lifetime starts open')
    return {
      ...recording,
      finish: () => recording.finish().finally(() => life.close()),
      cancel: () => {
        recording.cancel()
        life.close()
      },
    }
  } catch (error) {
    life.close()
    throw error
  }
}
