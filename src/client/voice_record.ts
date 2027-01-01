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
import { time_real, type Time, type TimerHandle } from '../shared/time'
import { piece_bytes_max } from '../shared/take'
import { board_query } from '../shared/board_session'
import { whiteboard_path } from '../shared/whiteboard'
import { page_write, reply_unused } from './page_generation'
import { base64_bytes, bytes_base64 } from './picture_attach'
import {
  decode_orphans,
  hearing_deaf,
  hearing_deafened,
  hearing_none,
  hearing_paused,
  hearing_silent,
  hearing_tick,
  levels_beside,
  samples_peak,
} from './voice_heard'
import { microphone_healing, plain_wanted, type HealTimers, type Turns } from './microphone_heal'
import { voice_healed, voice_report } from './voice_report'
import { webm_join } from './webm_join'
import { telemetry_microphone, type MicrophoneStage } from './telemetry'

export type Stop = () => void
const noop: Stop = () => undefined

export type Lifetime = {
  readonly signal: AbortSignal
  readonly phase: 'live' | 'paused' | 'closed'
  elapsed_ms(): number
  after(ms: number, run: () => void): Stop
  every(ms: number, run: () => void): Stop
  on_end(run: Stop): Stop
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
  return {
    get signal() { return controller.signal },
    get phase() { return phase },
    elapsed_ms: () => time.elapsed_ms(),
    after: (ms, run) =>
      phase === 'live' ? timer_after(time, controller.signal, ends, ms, run) : noop,
    every: (ms, run) =>
      phase === 'live' ? timer_every(time, controller.signal, ends, ms, run) : noop,
    on_end: (run) => {
      if (phase !== 'live') return noop
      ends.add(run)
      return () => void ends.delete(run)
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
    },
    close() {
      if (phase === 'closed') return
      const live = phase === 'live'
      phase = 'closed'
      if (live) controller.abort()
      drain(ends)
    },
  }
}

export type TapEar = (stream: MediaStream, live: () => boolean, levels: readonly number[]) => Stop

export class VoiceError extends Error {}

const opus = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
export const formats = [...opus, 'audio/webm']

export type VoiceAbility = 'ready' | 'insecure' | 'none'

export function voice_ability(): VoiceAbility {
  if (!window.isSecureContext) return 'insecure'

  const recorder = typeof MediaRecorder !== 'undefined'
  const format = recorder && formats.some((type) => MediaRecorder.isTypeSupported(type))
  return format && navigator.mediaDevices?.getUserMedia !== undefined ? 'ready' : 'none'
}

export type Recording = {
  levels: readonly number[]

  pauses: readonly number[]

  seconds: () => number

  dead: () => boolean

  waking: () => boolean

  heard: () => boolean

  readonly after: string | undefined

  pause: () => void
  resume: () => void

  finish: () => Promise<VoiceDraft>

  cancel: () => void
}

export { levels_per_second }

export const silent_text = 'The microphone gives no sound.'
export const dead_text = `${silent_text} Start again, or reload if it stays silent.`

export function microphone_mending(
  held: Held,
  live: () => boolean,
  ended: () => void,
  turns: Turns,
  timers: HealTimers,
  open: (plain: boolean) => Promise<Held | null>,
  tap_ear: TapEar,
  plain_asks = true,
) {
  const healed = voice_healed
  try {
    return microphone_healing(
      held,
      {
        ...turns,
        live,
        ended,
        healed,
        open,
        plain_asks,
        listen: (stream, on, done, levels) => meter(stream, on, done, levels, timers, tap_ear),
      },
      timers,
    )
  } catch (error) {
    held_release(held)
    throw error
  }
}

function audio_context(): typeof AudioContext | undefined {
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  )
}

function context_listening(stream: MediaStream, Context: typeof AudioContext) {
  const context = new Context()
  try {
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaStreamSource(stream).connect(analyser)
    analyser.connect(context.createMediaStreamDestination())
    void context.resume()
    const wave = new Float32Array(analyser.fftSize)

    const peak = () => {
      if (context.state !== 'running') return null

      analyser.getFloatTimeDomainData(wave)
      return samples_peak(wave)
    }
    return { context, peak }
  } catch (error) {
    void context.close()
    throw error
  }
}

let deaf_last = false
const meter_orphans = decode_orphans()

function meter_sampler(
  stream: MediaStream,
  live: () => boolean,
  levels: number[],
  context: AudioContext,
  peak: () => number | null,
) {
  let hearing = deaf_last ? hearing_deafened : hearing_none
  let beside = deaf_last ? levels_beside(stream, live, meter_orphans) : null
  let ever = false
  const tick = () => {
    if (!live()) return

    const loudest = peak()

    if (loudest === null && hearing.deaf === 0) void context.resume()

    const was_silent = hearing_silent(hearing)
    beside?.tick()
    hearing = hearing_tick(hearing, loudest, beside?.heard() ?? false, document.hidden)

    deaf_last = hearing_deaf(hearing)
    ever ||= hearing.unheard === 0 && !document.hidden

    if (deaf_last) {
      beside ??= levels_beside(stream, live, meter_orphans)
      levels.push(beside.level())
    } else {
      beside?.stop()
      beside = null

      if (loudest !== null) levels.push(Math.sqrt(Math.min(1, loudest)))
    }

    if (hearing_silent(hearing) && !was_silent) void voice_report(stream, context, meter_orphans)
  }
  return {
    pause: () => {
      beside?.pause()
      hearing = hearing_paused(hearing)
    },
    tick,
    stop: () => beside?.stop(),
    dead: () => hearing_silent(hearing),
    hearing: () => ({ unheard_ms: (hearing.unheard * 1000) / levels_per_second, ever }),
  }
}

export function meter(
  stream: MediaStream,
  live: () => boolean,
  ended: () => void,
  levels: number[],
  timers: HealTimers,
  tap_ear: TapEar,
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
  let untap: Stop = noop
  let sampled: ReturnType<typeof meter_sampler> | undefined
  try {
    const release = tap_ear(stream, live, levels)
    untap = release
    const listening = meter_sampler(stream, live, levels, context, peak)
    sampled = listening
    let stopped = false
    let stop_timer = timers.every(1000 / levels_per_second, listening.tick)
    const pause = () => {
      listening.pause()
      stop_timer()
      stop_timer = noop
    }
    const resume = () => {
      if (stopped || stop_timer !== noop) return
      stop_timer = timers.every(1000 / levels_per_second, listening.tick)
    }
    const stop = () => {
      if (stopped) return
      stopped = true
      stop_timer()
      stop_timer = noop
      release()
      listening.stop()
      let_go()
      void context.close()
    }
    return {
      stream, levels, pause, resume, stop, dead: listening.dead, hearing: listening.hearing,
    }
  } catch (error) {
    try {
      untap()
      sampled?.stop()
    } catch {}
    void context.close()
    throw error
  }
}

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

let opened = false
let permission: PermissionStatus | null = null

export const microphone_access = () =>
  opened || permission?.state === 'granted' ? 'granted' : 'ask'

export async function microphone_permission_read(): Promise<void> {
  if (permission !== null || voice_ability() !== 'ready') return

  const name = 'microphone' as PermissionName
  permission = (await navigator.permissions?.query({ name }).catch(() => null)) ?? null
}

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

export type MicrophoneWanted = boolean | 'raw'
const untouched = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }

async function microphone(
  plain: MicrophoneWanted,
  time: Time,
  sig?: AbortSignal,
): Promise<MediaStream | null> {
  if (sig?.aborted) return null

  const granted = microphone_access() === 'granted'
  const audio =
    plain === 'raw' ? untouched
    : plain ? { echoCancellation: false }
    : true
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

    throw new VoiceError('The microphone did not start. Close what else uses it and try again.')
  }
}

export type Held = { readonly stream: MediaStream; readonly session_back: () => void }

export async function microphone_open(
  plain: MicrophoneWanted = plain_wanted(),
  time: Time = time_real,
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

export const primed_ms_max = 4000
export const lifted_ms = 500

export const held_release = ({ stream, session_back }: Held) => {
  stream_stop(stream)
  session_back()
}

export const sounding = ({ stream }: Held) =>
  stream.getAudioTracks().some((track) => track.readyState === 'live' && !track.muted)

export async function microphone_taken(time: Time = time_real): Promise<Held> {
  const held = await microphone_open(plain_wanted(), time)
  assert(held !== null, 'an uncanceled microphone request opens or throws')
  return held
}

export type PrimeEvents = {
  readonly onPointerDown: (
    event?: Partial<Pick<PointerEvent, 'pointerType' | 'button' | 'isPrimary'>>,
  ) => void
  readonly onPointerLeave: (event: PointerEvent) => void
  readonly onPointerUp: () => void
  readonly onPointerCancel: () => void
}

export declare const prime_events: PrimeEvents

const blobs_split = (blobs: readonly Blob[]) =>
  blobs.flatMap((blob) => {
    const count = Math.ceil(blob.size / piece_bytes_max)
    const at = (n: number) => n * piece_bytes_max
    return Array.from({ length: count }, (_, n) => blob.slice(at(n), at(n + 1)))
  })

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
    named: () => phase === 'stored' || phase === 'posting' ? draft : undefined,
  }
}

async function pieces_joined(pieces: readonly (readonly Blob[])[]) {
  const read = pieces.map(async (parts) => new Uint8Array(await new Blob([...parts]).arrayBuffer()))
  const files = (await Promise.all(read)).filter((file) => file.length > 0)
  const longer = (a: Uint8Array, b: Uint8Array) => (b.length > a.length ? b : a)
  const longest = files.reduce(longer, new Uint8Array())
  const joined = files.length > 1 ? webm_join(files) : longest
  return { data: joined ?? longest, whole: joined !== null }
}

async function voice_draft(
  session: string,
  pieces: readonly (readonly Blob[])[],
  seconds: number,
  levels: number[],
  early: string | undefined,
  raw: boolean,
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
  const sound = { session, type, seconds: length, audio: bytes_base64(data), ...drawn }
  const draft = { ...sound, ...heard, ...(raw && { raw }) }

  if (!voice_draft_valid(draft, session)) throw new VoiceError('Cannot send this recording.')

  return draft as VoiceDraft
}

function spoken_clock(elapsed_ms: () => number) {
  let spoken_ms = 0
  let live_since_ms: number | null = elapsed_ms()
  const said_ms = () =>
    spoken_ms + (live_since_ms === null ? 0 : elapsed_ms() - live_since_ms)
  return {
    said_ms,
    live: () => live_since_ms !== null,
    hold() {
      spoken_ms = said_ms()
      live_since_ms = null
    },
    go() {
      live_since_ms = elapsed_ms()
    },
    back(to_ms: number) {
      spoken_ms = to_ms
      live_since_ms = null
    },
  }
}

type Piece = {
  readonly recorder: MediaRecorder
  readonly parts: Blob[]
  readonly ended: Promise<void>

  readonly from_ms: number
  readonly from: number
}

const piece_stop = ({ recorder }: Piece) => {
  if (recorder.state !== 'inactive') recorder.stop()
}


function early_lifetime(signal: AbortSignal) {
  const owner = new AbortController()
  const abort = () => owner.abort()
  if (signal.aborted) owner.abort()
  else signal.addEventListener('abort', abort, { once: true })
  const cancel = () => {
    owner.abort()
    signal.removeEventListener('abort', abort)
  }
  return { signal: owner.signal, cancel }
}

function limit_watch(
  timers: HealTimers,
  said_ms: () => number,
  full: () => void,
  spent_seconds: number,
) {
  let stop_limit: Stop = noop
  const start = () => {
    stop_limit = timers.every(250, () => {
      if (said_ms() >= (voice_seconds_max - spent_seconds) * 1000) full()
    })
  }
  const stop = () => {
    stop_limit()
    stop_limit = noop
  }
  const idle = () => stop_limit === noop
  return { start, stop, idle }
}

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

export type VoiceSpent = {
  readonly seconds: number
  readonly bytes: number
  readonly audio?: string
}

const raw_bits_per_second = 48_000

const nothing_spent: VoiceSpent = { seconds: 0, bytes: 0 }

function pieces_recorder(
  { session, format, clock, after, signal, raw }: {
    raw: boolean
    session: string
    format: string
    clock: ReturnType<typeof spoken_clock>
    after: (ms: number, run: () => void) => Stop
    signal: AbortSignal
  },
  spent: VoiceSpent,
  full: () => void,
) {
  const bits = raw ? raw_bits_per_second : voice_bits_per_second
  const options = { mimeType: format, audioBitsPerSecond: bits }
  const pieces: Piece[] = []

  const before = () => {
    const prior = spent.audio === undefined ? [] : [new Blob([base64_bytes(spent.audio)])]
    return [...prior, ...pieces.flatMap((piece) => piece.parts)]
  }
  let early: ReturnType<typeof voice_early> | null = null
  const begin = (stream: MediaStream, from: number) => {
    const recorder = new MediaRecorder(stream, options)
    const ended = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
    const parts: Blob[] = []
    const heard = raw ? null : (early ??= voice_early(session, before, after, signal))
    const piece: Piece = { recorder, parts, ended, from_ms: clock.said_ms(), from }
    recorder.ondataavailable = (event) => {
      heard?.add(event.data)
      parts.push(event.data)
      const bytes = pieces.flatMap((piece) => piece.parts).reduce((sum, { size }) => sum + size, 0)

      if (bytes > voice_bytes_max - spent.bytes - 2 * (bits / 8)) full()
    }
    recorder.start(1000)
    pieces.push(piece)
  }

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

  const able = (heard: boolean) =>
    format.startsWith('audio/webm') || (!heard && pieces.length === 1)
  return { pieces, begin, away, able, early: () => early?.named() }
}

function pieces_pausing(
  { pieces, begin }: ReturnType<typeof pieces_recorder>,
  clock: ReturnType<typeof spoken_clock>,
  levels: () => readonly number[],
) {
  const pauses: number[] = []
  const owners: (Piece | undefined)[] = []
  let paused = false
  const back = (stream: MediaStream) => {
    assert(!paused, 'a paused recording opens no replacement microphone')
    begin(stream, levels().length)
    clock.go()
  }
  const pause = () => {
    if (paused) return

    paused = true
    owners.push(pieces.at(-1))
    pauses.push(levels().length)

    if (!clock.live()) return

    clock.hold()
    pieces.at(-1)?.recorder.pause()
  }
  const resume = () => {
    if (!paused) return

    paused = false
    const recorder = pieces.at(-1)?.recorder

    if (recorder?.state !== 'paused') return

    recorder.resume()
    clock.go()
  }
  const discard = (piece: Piece | undefined) => {
    while (owners.length > 0 && owners.at(-1) === piece) {
      owners.pop()
      pauses.pop()
    }
  }
  return { pauses, back, pause, resume, discard, paused: () => paused }
}

export type RecordHost = {
  readonly signal: AbortSignal
  readonly timers: HealTimers
  take_microphone(): Promise<Held | null>
  open_microphone(plain: MicrophoneWanted): Promise<Held | null>
  unprime(): void
  tap_ear: TapEar
  on_end(run: Stop): Stop
}

function recording_begin(
  taped: ReturnType<typeof pieces_recorder>,
  input: ReturnType<typeof microphone_mending>,
  stream: MediaStream,
  begun: () => void,
) {
  try {
    taped.begin(stream, 0)
    taped.pieces[0]!.recorder.onstart = begun
  } catch (error) {
    for (const { recorder } of taped.pieces) recorder.ondataavailable = null
    taped.pieces.forEach(piece_stop)
    input.stop()
    throw error
  }
}

function recording_turns(
  taped: ReturnType<typeof pieces_recorder>,
  pausing: ReturnType<typeof pieces_pausing>,
  levels: () => number[],
) {
  return {
    able: taped.able,
    away: (heard: boolean) => {
      const piece = taped.pieces.at(-1)
      taped.away(heard, levels())
      if (!heard) pausing.discard(piece)
    },
    back: pausing.back,
    paused: pausing.paused,
  }
}

function recording_build(
  session: string,
  format: string,
  held: Held,
  spent: VoiceSpent,
  full: () => void,
  host: RecordHost,
  raw: boolean,
  begun: () => void,
): Recording {
  const { signal, timers } = host
  const early = early_lifetime(signal)
  const clock = spoken_clock(() => timers.elapsed_ms())
  const { said_ms } = clock
  const taped = pieces_recorder(
    {
      session, format, clock, after: timers.after, signal: early.signal, raw,
    },
    spent, full,
  )
  const { pieces } = taped
  const pausing = pieces_pausing(taped, clock, () => input.levels)
  const turns = recording_turns(taped, pausing, () => input.levels)
  const input = microphone_mending(
    held, clock.live, full, turns, timers,
    raw ? () => host.open_microphone('raw') : host.open_microphone,
    raw ? () => noop : host.tap_ear,
    !raw,
  )
  recording_begin(taped, input, held.stream, begun)
  const limit = limit_watch(timers, said_ms, full, spent.seconds)
  limit.start()
  let released = false
  const release = () => {
    if (released) return
    released = true
    unhook()
    limit.stop()
    input.stop()
  }
  const draft = (seconds: number) =>
    voice_draft(
      session, pieces.map((piece) => piece.parts), seconds, input.levels, taped.early(), raw,
    )
  const { finish, cancel: end_cancel } = recorder_end(pieces, release, draft, said_ms)
  const cancel = () => {
    early.cancel()
    end_cancel()
  }
  const unhook = host.on_end(cancel)
  const pause = () => {
    pausing.pause()
    limit.stop()
    input.pause()
  }
  const resume = () => {
    if (signal.aborted || released) return
    pausing.resume()
    if (limit.idle()) limit.start()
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
  raw = false,
): Promise<Recording | null> {
  const { signal } = host
  if (signal.aborted) return null

  const format = formats.find((type) => MediaRecorder.isTypeSupported(type))
  if (format === undefined) {
    host.unprime()
    throw new VoiceError('This browser cannot record.')
  }

  const pressed_ms = host.timers.elapsed_ms()
  const stage_told = (stage: MicrophoneStage) =>
    telemetry_microphone(stage, host.timers.elapsed_ms() - pressed_ms)
  if (raw) host.unprime()
  const held = await (raw ? host.open_microphone('raw') : host.take_microphone())
  if (held === null) return null
  if (signal.aborted) {
    held_release(held)
    return null
  }
  stage_told('opened')
  const recording = recording_build(
    session, format, held, spent, full, host, raw, () => stage_told('recording'),
  )
  stage_told('built')
  return recording
}

export async function voice_record(
  session: string,
  full: () => void,
  spent: VoiceSpent = nothing_spent,
  time: Time = time_real,
): Promise<Recording> {
  const life = lifetime_create(time)
  const timers = { elapsed_ms: life.elapsed_ms, after: life.after, every: life.every }
  try {
    const recording = await record_in_scope(
      session,
      full,
      {
        signal: life.signal,
        timers,
        take_microphone: () => microphone_open(plain_wanted(), time, life.signal),
        open_microphone: (plain) => microphone_open(plain, time, life.signal),
        unprime: noop,
        tap_ear: () => noop,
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
