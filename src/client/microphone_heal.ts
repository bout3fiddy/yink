// A microphone that mends itself while it records. Another app that plays or records, as Photos
// does, can leave an iPad handing this page a microphone that says it is live and gives nothing
// but nought, until the app is shut down and opened again (2026-12-17). Nothing on the page says
// so but the sound: an open microphone hears its room. So where nothing is heard, the one in hand
// is let go, the device is given a moment to close it, and another is opened. Whoever records
// ends what it was recording and goes on with the next (`Turns`). Three ways are tried, each
// asking more of the device than the last; then the person is told.

import { session_say } from './script_tones'
import type { meter } from './voice_record'

type Way = {
  // How long nothing at all is heard before this way is tried.
  readonly unheard_ms: number

  // How long the device has to close the old microphone.
  readonly rest_ms: number

  // Whether the page says meanwhile that it only plays sound, so that its turn back to recording
  // sets the device's sound up from the start.
  readonly session: boolean

  // Whether the next is opened without echo cancellation, which an iPad reads by another part.
  readonly plain: boolean
}

export const heal_ways: readonly Way[] = [
  { unheard_ms: 800, rest_ms: 250, session: false, plain: false },
  { unheard_ms: 1200, rest_ms: 500, session: true, plain: false },
  { unheard_ms: 2000, rest_ms: 500, session: true, plain: true },
]

// One that has been heard may be a headset that gives nought between words. Nought for longer
// than a pause is asked of it, unless the device says it has muted it, and one recording turns
// this many times at most.
export const parted_ms = 2500
export const heal_turns_max = 6
const look_ms = 100

// Which way to try now, or none: nothing is wrong yet, or nothing is left to try.
export function heal_way(
  { tries, turns }: { tries: number; turns: number },
  { unheard_ms, ever, muted }: { unheard_ms: number; ever: boolean; muted: boolean },
): Way | null {
  const way = heal_ways[tries]

  if (way === undefined || turns >= heal_turns_max) return null

  return unheard_ms >= (ever && !muted ? parted_ms : way.unheard_ms) ? way : null
}

type Held = { readonly stream: MediaStream; readonly session_back: () => void }

// What the recording does as one microphone makes way for another.
export type Turns = {
  // Whether it could go on with another, having heard something of this one or nothing.
  able: (heard: boolean) => boolean

  // Ends what it was recording. What heard nothing is not worth keeping.
  away: (heard: boolean) => void
  back: (stream: MediaStream) => void

  // Whether the person has paused it. Its clock also stands still while microphones change.
  paused: () => boolean
}

type Healing = Turns & {
  live: () => boolean
  ended: () => void
  open: (plain: boolean) => Promise<Held>
  listen: (stream: MediaStream, live: () => boolean, ended: () => void, levels: number[]) =>
    ReturnType<typeof meter>

  // Told once a microphone is heard after others were not.
  healed: (way: Way, tries: number, took_ms: number) => void
}

type State =
  | { phase: 'open'; held: Held; heard: ReturnType<typeof meter> }
  | { phase: 'turning' | 'lost' | 'closed' }

// Whether only a microphone without echo cancellation was heard, so the next begins there.
let plain_heard = false
export const plain_wanted = () => plain_heard

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

// A recording's microphones: the one it has, how many were tried since one was last heard, and
// how many times it has turned from one to another in all.
type Mending = {
  readonly healing: Healing
  readonly levels: number[]
  state: State
  tries: number
  turns: number
  silent_since_ms: number
}

const closed = (mending: Mending) => mending.state.phase === 'closed'

function hear(mending: Mending, held: Held): void {
  const { listen, live } = mending.healing
  const heard = listen(held.stream, live, () => taken(mending), mending.levels)
  mending.state = { phase: 'open', held, heard }
}

// The device ended it. Another is opened at once, where the recording can go on. While it is
// paused or out of sight, no microphone opens that nobody asked for.
function taken(mending: Mending): void {
  const { state, healing, tries, turns } = mending

  if (state.phase !== 'open') return

  const way = heal_ways[tries]
  const going = healing.live() && !document.hidden && turns < heal_turns_max

  if (way && going && healing.able(state.heard.hearing().ever)) void turn(mending, way)
  else healing.ended()
}

// Lets go of the one in hand, which closes before another is asked for.
function let_go(mending: Mending): void {
  const { state, healing } = mending

  if (state.phase !== 'open') return

  mending.state = { phase: 'turning' }

  if (mending.tries === 0) mending.silent_since_ms = performance.now()

  healing.away(state.heard.hearing().ever)
  state.heard.stop()
  state.held.session_back()
}

async function turn(mending: Mending, way: Way): Promise<void> {
  const { healing } = mending
  let_go(mending)
  mending.tries += 1
  mending.turns += 1

  if (way.session) session_say(true)

  await wait(way.rest_ms)

  // Paused or out of sight meanwhile, the next waits to be asked for.
  while (!closed(mending) && (healing.paused() || document.hidden)) await wait(look_ms)

  if (closed(mending)) return session_say(false)

  const next = await healing.open(way.plain || plain_heard).catch(() => null)

  if (closed(mending)) {
    for (const track of next?.stream.getTracks() ?? []) track.stop()
    return next?.session_back()
  }

  if (next !== null) {
    hear(mending, next)
    return healing.back(next.stream)
  }

  const another = heal_ways[mending.tries]

  if (another) return turn(mending, another)

  mending.state = { phase: 'lost' }
}

function look(mending: Mending): void {
  const { state, healing, tries, turns, silent_since_ms } = mending

  if (state.phase !== 'open' || !healing.live() || document.hidden) return

  const hearing = state.heard.hearing()

  if (hearing.ever && hearing.unheard_ms === 0) {
    const way = heal_ways[tries - 1]

    if (way) {
      plain_heard ||= way.plain
      healing.healed(way, tries, performance.now() - silent_since_ms)
    }

    mending.tries = 0
    return
  }

  const muted = state.held.stream.getAudioTracks().every((track) => track.muted)
  const way = heal_way({ tries, turns }, { ...hearing, muted })

  if (way && healing.able(hearing.ever)) void turn(mending, way)
}

const dead = ({ state }: Mending) =>
  state.phase === 'lost' || (state.phase === 'open' && state.heard.dead())

export function microphone_healing(first: Held, healing: Healing) {
  const levels: number[] = []
  const state: State = { phase: 'turning' }
  const mending: Mending = { healing, levels, state, tries: 0, turns: 0, silent_since_ms: 0 }
  hear(mending, first)
  const timer = window.setInterval(() => look(mending), look_ms)
  return {
    levels,

    // Whether another microphone is being tried, and is not heard yet.
    waking: () => mending.state.phase === 'turning' || (mending.tries > 0 && !dead(mending)),
    heard: () => mending.state.phase === 'open' && mending.state.heard.hearing().ever,
    dead: () => dead(mending),
    stop: () => {
      window.clearInterval(timer)
      const was = mending.state
      mending.state = { phase: 'closed' }

      if (was.phase !== 'open') return

      was.heard.stop()
      was.held.session_back()
    },
  }
}
