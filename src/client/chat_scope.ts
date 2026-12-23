// One scope per open chat: owns the chat's lifetime signal, timers, primed microphone,
// recording, device healing and optional auto-send ear. Pausing retires the current lifetime
// and all running work together; closing retires the chat permanently.

import type { PointerEvent } from 'react'
import { assert } from '../shared/assert'
import { time_real, type Time } from '../shared/time'
import { ChatEar, type ScopeEar } from './auto_ear'
import { AutoSend } from './auto_send'
import { plain_wanted, type HealTimers, type Turns } from './microphone_heal'
import {
  held_release,
  lifted_ms,
  lifetime_create,
  microphone_access,
  microphone_mending,
  microphone_open,
  primed_ms_max,
  record_in_scope,
  sounding,
  voice_ability,
  type Held,
  type Lifetime,
  type MicrophoneWanted,
  type PrimeEvents,
  type Recording,
  type Stop,
  type TapEar,
  type VoiceSpent,
} from './voice_record'

export type { Stop }

export type Listening = AutoSend & {
  readonly ear: ScopeEar
}

export type ChatScope = {
  readonly signal: AbortSignal
  readonly primed: PrimeEvents
  after(ms: number, run: () => void): Stop
  every(ms: number, run: () => void): Stop
  record(full: () => void, spent?: VoiceSpent, raw?: boolean): Promise<Recording | null>
  auto_send(board: AutoSend['board']): Listening
  pause(): void
  resume(): void
  close(): void
}

export type ScopeRuntime = {
  readonly time: Time
  elapsed_ms(): number
  signal(): AbortSignal
  every(ms: number, run: () => void): Stop
  on_end(run: Stop): Stop
  take_microphone(): Promise<Held | null>
  mending(
    held: Held,
    live: () => boolean,
    ended: () => void,
    turns: Turns,
  ): ReturnType<typeof microphone_mending>
}

const noop: Stop = () => undefined
const runtimes = new WeakMap<ChatScope, ScopeRuntime>()

export function scope_runtime(scope: ChatScope): ScopeRuntime {
  const runtime = runtimes.get(scope)
  assert(runtime !== undefined, 'scope came from chat_scope')
  return runtime
}

type Prime =
  | { phase: 'cold' }
  | { phase: 'opening' | 'warm'; opening: Promise<Held | null>; stop_timer: Stop }

function scope_primer(life: Lifetime, time: Time) {
  let primed: Prime = { phase: 'cold' }
  const prime_take = (): Promise<Held | null> | null => {
    if (primed.phase === 'cold') return null
    const taken = primed
    primed = { phase: 'cold' }
    taken.stop_timer()
    return taken.opening
  }
  const unprime = (): void => {
    void prime_take()?.then((held) => {
      if (held !== null) held_release(held)
    }, () => undefined)
  }
  const prime = (event?: Pick<PointerEvent, 'pointerType'>): void => {
    // On iOS/iPadOS touch screens, opening the microphone during pointerdown triggers an audio
    // session transition that cancels the touch (pointercancel + touchcancel) before click fires.
    if (event?.pointerType === 'touch') return
    if (life.phase !== 'live' || primed.phase !== 'cold') return
    if (voice_ability() !== 'ready' || microphone_access() !== 'granted') return

    const opening = microphone_open(plain_wanted(), time, life.signal)
    const stop_timer = life.after(primed_ms_max, unprime)
    const mine: Prime = { phase: 'opening', opening, stop_timer }
    primed = mine
    void opening.then(
      (held) => {
        if (primed !== mine) return
        if (held === null) prime_take()
        else mine.phase = 'warm'
      },
      () => {
        if (primed === mine) prime_take()
      },
    )
  }
  const lifted = (): void => {
    if (primed.phase === 'cold') return
    primed.stop_timer()
    primed.stop_timer = life.after(lifted_ms, unprime)
  }
  const take = async (): Promise<Held | null> => {
    if (life.phase !== 'live') return null
    const sig = life.signal
    const taken = prime_take()
    if (taken !== null) {
      const held = await taken.catch(() => null)
      if (sig.aborted) {
        if (held !== null) held_release(held)
        return null
      }
      if (held !== null && sounding(held)) return held
      if (held !== null) held_release(held)
    }
    return await microphone_open(plain_wanted(), time, sig)
  }
  const events: PrimeEvents = {
    onPointerDown: prime,
    onPointerLeave: ({ buttons }: PointerEvent) => {
      if (buttons !== 0) unprime()
    },
    onPointerUp: lifted,
    onPointerCancel: unprime,
  }
  return { events, take, unprime }
}

type Tap = {
  readonly stream: MediaStream
  readonly live: () => boolean
  readonly levels: readonly number[]
  untap: Stop
}

function scope_ears(session: string, life: Lifetime) {
  let active_ear: ChatEar | null = null
  let active_auto: AutoSend | null = null
  const taps = new Set<Tap>()
  const tap_ear: TapEar = (stream, live, levels) => {
    const entry: Tap = { stream, live, levels, untap: noop }
    taps.add(entry)
    if (active_ear !== null) entry.untap = active_ear.tap(stream, live, levels)
    return () => {
      if (!taps.delete(entry)) return
      entry.untap()
      entry.untap = noop
    }
  }
  const auto_send = (board: AutoSend['board']): Listening => {
    active_auto?.dispose()
    const ear = new ChatEar({
      session,
      signal: () => life.signal,
      elapsed_ms: () => life.elapsed_ms(),
      every: (ms, run) => life.every(ms, run),
    })
    active_ear = ear
    if (life.phase === 'live') {
      ear.start()
      for (const entry of taps) entry.untap = ear.tap(entry.stream, entry.live, entry.levels)
    }
    const auto = new AutoSend(session, board, {
      ear,
      signal: () => life.signal,
      elapsed_ms: () => life.elapsed_ms(),
      every: (ms, run) => life.every(ms, run),
      on_dispose: () => {
        ear.pause()
        if (active_ear === ear) {
          active_ear = null
          for (const entry of taps) entry.untap = noop
        }
        if (active_auto === auto) active_auto = null
      },
    })
    active_auto = auto
    return auto
  }
  const pause = () => {
    active_auto?.pause()
    active_ear?.pause()
  }
  const resume = () => {
    active_ear?.start()
    active_auto?.resume()
  }
  const close = () => {
    active_auto?.dispose()
  }
  return { tap_ear, auto_send, pause, resume, close }
}

export function chat_scope(session: string, time: Time = time_real): ChatScope {
  const life = lifetime_create(time)
  const primer = scope_primer(life, time)
  const ears = scope_ears(session, life)
  const timers: HealTimers = { elapsed_ms: life.elapsed_ms, after: life.after, every: life.every }
  const open_for = (sig: AbortSignal) => (plain: MicrophoneWanted) =>
    microphone_open(plain, time, sig)
  const scope: ChatScope = {
    get signal() { return life.signal },
    primed: primer.events,
    after: life.after,
    every: life.every,
    record: (full, spent, raw) =>
      record_in_scope(
        session,
        full,
        {
          signal: life.signal,
          timers,
          take_microphone: () => primer.take(),
          open_microphone: open_for(life.signal),
          unprime: primer.unprime,
          tap_ear: ears.tap_ear,
          on_end: life.on_end,
        },
        spent,
        raw,
      ),
    auto_send: ears.auto_send,
    pause() {
      if (life.phase !== 'live') return
      primer.unprime()
      ears.pause()
      life.pause()
    },
    resume() {
      if (life.phase !== 'paused') return
      life.resume()
      ears.resume()
    },
    close() {
      if (life.phase === 'closed') return
      primer.unprime()
      ears.close()
      life.close()
    },
  }
  runtimes.set(scope, {
    time,
    elapsed_ms: life.elapsed_ms,
    signal: () => life.signal,
    every: life.every,
    on_end: life.on_end,
    take_microphone: primer.take,
    mending: (held, live, ended, turns) =>
      microphone_mending(held, live, ended, turns, timers, open_for(life.signal), ears.tap_ear),
  })
  return scope
}
