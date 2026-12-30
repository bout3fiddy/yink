import { session_say } from './script_tones'
import type { meter } from './voice_record'

type Stop = () => void
const noop: Stop = () => undefined

export type HealTimers = {
  elapsed_ms(): number
  after(ms: number, run: () => void): Stop
  every(ms: number, run: () => void): Stop
}

type Way = {
  readonly unheard_ms: number

  readonly rest_ms: number

  readonly session: boolean

  readonly plain: boolean
}

export const heal_ways: readonly Way[] = [
  { unheard_ms: 800, rest_ms: 250, session: false, plain: false },
  { unheard_ms: 1200, rest_ms: 500, session: true, plain: false },
  { unheard_ms: 2000, rest_ms: 500, session: true, plain: true },
]

export const parted_ms = 2500
export const heal_turns_max = 6
const look_ms = 100

export function heal_way(
  { tries, turns }: { tries: number; turns: number },
  { unheard_ms, ever, muted }: { unheard_ms: number; ever: boolean; muted: boolean },
): Way | null {
  const way = heal_ways[tries]

  if (way === undefined || turns >= heal_turns_max) return null

  return unheard_ms >= (ever && !muted ? parted_ms : way.unheard_ms) ? way : null
}

type Held = { readonly stream: MediaStream; readonly session_back: () => void }

export type Turns = {
  able: (heard: boolean) => boolean

  away: (heard: boolean) => void
  back: (stream: MediaStream) => void

  paused: () => boolean
}

type Healing = Turns & {
  live: () => boolean
  ended: () => void
  open: (plain: boolean) => Promise<Held | null>
  plain_asks?: boolean
  listen: (stream: MediaStream, live: () => boolean, ended: () => void, levels: number[]) =>
    ReturnType<typeof meter>

  healed: (way: Way, tries: number, took_ms: number) => void
}

type State =
  | { phase: 'open'; held: Held; heard: ReturnType<typeof meter> }
  | { phase: 'waiting'; way: Way; rest_until_ms: number; cancel_wait: Stop }
  | { phase: 'opening'; way: Way }
  | { phase: 'lost' | 'closed' }

let plain_heard = false
export const plain_wanted = () => plain_heard

const release_held = ({ stream, session_back }: Held) => {
  for (const track of stream.getTracks()) track.stop()
  session_back()
}

type Mending = {
  readonly healing: Healing
  readonly timers: HealTimers
  readonly levels: number[]
  state: State
  tries: number
  turns: number
  silent_since_ms: number
  gen: number
  paused: boolean
  stop_look: Stop
}

function hear(mending: Mending, held: Held): void {
  const { listen, live } = mending.healing
  const heard = listen(held.stream, live, () => taken(mending), mending.levels)
  mending.state = { phase: 'open', held, heard }
}

function taken(mending: Mending): void {
  const { state, healing, tries, turns } = mending

  if (state.phase !== 'open') return

  const way = heal_ways[tries]
  const going = healing.live() && !document.hidden && turns < heal_turns_max

  if (way && going && healing.able(state.heard.hearing().ever)) turn(mending, way)
  else healing.ended()
}

function let_go(mending: Mending): void {
  const { state, healing } = mending

  if (state.phase !== 'open') return

  if (mending.tries === 0) mending.silent_since_ms = mending.timers.elapsed_ms()

  healing.away(state.heard.hearing().ever)
  state.heard.stop()
  state.held.session_back()
}

function wait_turn(mending: Mending, way: Way, rest_until_ms: number, delay_ms: number): void {
  const gen = mending.gen
  const cancel_wait = mending.timers.after(delay_ms, () => {
    void Promise.resolve().then(() => {
      if (mending.gen === gen) turn_ready(mending)
    })
  })
  mending.state = { phase: 'waiting', way, rest_until_ms, cancel_wait }
}

function turn(mending: Mending, way: Way): void {
  let_go(mending)
  mending.tries += 1
  mending.turns += 1
  if (way.session) session_say(true)
  const rest_until_ms = mending.timers.elapsed_ms() + way.rest_ms
  wait_turn(mending, way, rest_until_ms, way.rest_ms)
}

function turn_ready(mending: Mending): void {
  if (mending.state.phase !== 'waiting') return

  const { way, rest_until_ms } = mending.state
  mending.state.cancel_wait = noop

  if (mending.healing.paused() || document.hidden) {
    return wait_turn(mending, way, rest_until_ms, look_ms)
  }

  if (way.session) session_say(true)
  ask(mending, way)
}

function try_next(mending: Mending): void {
  const another = mending.turns < heal_turns_max ? heal_ways[mending.tries] : undefined
  if (another) return turn(mending, another)

  session_say(false)
  mending.state = { phase: 'lost' }
}

function discard_replacement(mending: Mending, next: Held): void {
  const { state } = mending

  if (state.phase === 'open' && state.held === next) {
    mending.state = { phase: 'lost' }
    state.heard.stop()
    next.session_back()
    return
  }
  release_held(next)
}

function ask(mending: Mending, way: Way): void {
  const gen = (mending.gen += 1)
  mending.state = { phase: 'opening', way }
  void mending.healing.open(way.plain || plain_heard).then(
    (next) => {
      if (mending.gen !== gen || mending.state.phase !== 'opening') {
        if (next !== null) release_held(next)
        return
      }
      if (mending.healing.paused() || document.hidden) {
        if (next !== null) release_held(next)
        session_say(false)
        wait_turn(mending, way, 0, look_ms)
        return
      }
      if (next !== null) {
        try {
          hear(mending, next)
          mending.healing.back(next.stream)
        } catch {
          discard_replacement(mending, next)
          try_next(mending)
          return
        }
        return
      }
      try_next(mending)
    },
    () => {
      if (mending.gen !== gen || mending.state.phase !== 'opening') return
      try_next(mending)
    },
  )
}

function look(mending: Mending): void {
  const { state, healing, tries, turns, silent_since_ms } = mending

  if (state.phase !== 'open' || !healing.live() || document.hidden) return

  const hearing = state.heard.hearing()

  if (hearing.ever && hearing.unheard_ms === 0) {
    const way = heal_ways[tries - 1]

    if (way) {
      plain_heard ||= way.plain && healing.plain_asks === true
      healing.healed(way, tries, mending.timers.elapsed_ms() - silent_since_ms)
    }

    mending.tries = 0
    return
  }

  const muted = state.held.stream.getAudioTracks().every((track) => track.muted)
  const way = heal_way({ tries, turns }, { ...hearing, muted })

  if (way && healing.able(hearing.ever)) turn(mending, way)
}

const dead = ({ state }: Mending) =>
  state.phase === 'lost' || (state.phase === 'open' && state.heard.dead())

function mending_pause(mending: Mending): void {
  if (mending.state.phase === 'closed' || mending.paused) return
  mending.paused = true
  mending.stop_look()
  mending.stop_look = noop
  if (mending.state.phase === 'open') mending.state.heard.pause?.()
  if (mending.state.phase === 'waiting') {
    mending.gen += 1
    mending.state.cancel_wait()
    mending.state.cancel_wait = noop
    session_say(false)
  } else if (mending.state.phase === 'opening') {
    mending.gen += 1
    session_say(false)
    mending.state = {
      phase: 'waiting',
      way: mending.state.way,
      rest_until_ms: 0,
      cancel_wait: noop,
    }
  }
}

function mending_resume(mending: Mending): void {
  if (mending.state.phase === 'closed' || !mending.paused) return
  mending.paused = false
  mending.stop_look = mending.timers.every(look_ms, () => look(mending))
  if (mending.state.phase === 'open') mending.state.heard.resume?.()
  if (mending.state.phase === 'waiting') {
    const { way, rest_until_ms } = mending.state
    const left = rest_until_ms - mending.timers.elapsed_ms()
    if (left > 0) {
      if (way.session) session_say(true)
      wait_turn(mending, way, rest_until_ms, left)
    } else {
      turn_ready(mending)
    }
  }
}

function mending_stop(mending: Mending): void {
  const was = mending.state
  if (was.phase === 'closed') return
  mending.state = { phase: 'closed' }
  mending.gen += 1
  mending.stop_look()
  mending.stop_look = noop
  if (was.phase === 'waiting') {
    was.cancel_wait()
    session_say(false)
  } else if (was.phase === 'opening') {
    session_say(false)
  } else if (was.phase === 'open') {
    was.heard.stop()
    was.held.session_back()
  }
}

export function microphone_healing(first: Held, healing: Healing, timers: HealTimers) {
  const levels: number[] = []
  const mending: Mending = {
    healing,
    timers,
    levels,
    state: { phase: 'lost' },
    tries: 0,
    turns: 0,
    silent_since_ms: 0,
    gen: 0,
    paused: false,
    stop_look: noop,
  }
  hear(mending, first)
  mending.stop_look = timers.every(look_ms, () => look(mending))
  return {
    levels,

    waking: () =>
      mending.state.phase === 'waiting' ||
      mending.state.phase === 'opening' ||
      (mending.tries > 0 && !dead(mending)),
    heard: () => mending.state.phase === 'open' && mending.state.heard.hearing().ever,
    dead: () => dead(mending),
    pause: () => mending_pause(mending),
    resume: () => mending_resume(mending),
    stop: () => mending_stop(mending),
  }
}
