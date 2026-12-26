// The microphone of a device, and what records it. What is recorded is a file as browsers make it,
// with the text the person said in it, so that a recording found anywhere tells whose it is.

import { prng_named } from '../outside/chance'
import type { Computer } from '../outside/computer'
import { loudness } from '../outside/meetings_page'
import type { Prng } from '../prng'
import type { PageWindow } from './dom'
import type { Page } from './page'
import { piece_make, Speaking, type FileKind, type Loudness } from './speaking'

// How a microphone does: it hears somebody, or a quiet room; it gives nothing but noughts; another
// app has it; there is none; or it takes long to start.
export type Hearing = 'speech' | 'quiet' | 'nought' | 'busy' | 'none' | 'late'

// How a browser does what a page asks of it with sound that was recorded, or that it would send in
// a call: as it should, late, never, or not at all.
export type Way = 'well' | 'slow' | 'never' | 'fails'

const loud: Record<Loudness, (prng: Prng) => number> = {
  voice: (prng) => 0.05 + prng.below(600) / 1000, room: () => 0.0005, none: () => 0,
}
export const loud_as = (holds: Loudness, prng: Prng): number => loud[holds](prng)

// What a browser says it can record, the file it makes, and what it calls that file.
export type Format = { readonly kind: FileKind; readonly says: string; readonly takes: RegExp }
export const formats = {
  'WebM as Chrome has it': { kind: 'webm', says: 'audio/webm;codecs=opus',
    takes: /^audio\/webm(; ?codecs="?(opus|pcm)"?)?$/i },
  'WebM as Firefox has it': { kind: 'webm', says: 'audio/webm; codecs=opus',
    takes: /^audio\/webm(; ?codecs="?opus"?)?$/i },
  'Ogg as Firefox has it': { kind: 'ogg', says: 'audio/ogg; codecs=opus',
    takes: /^audio\/ogg(; ?codecs="?opus"?)?$/i },
  'MP4 as Safari has it': { kind: 'mp4', says: 'audio/mp4',
    takes: /^audio\/mp4(; ?codecs="?(mp4a\.40\.2|opus|alac|pcm)"?)?$/i },
  'MP4 as Chrome has it': { kind: 'mp4', says: 'audio/mp4;codecs=opus',
    takes: /^audio\/mp4(; ?codecs="?(mp4a\.40\.2|opus)"?)?$/i },
} as const satisfies Record<string, Format>
// When the next recorder that is started fails.
export type Failing = 'at its start' | 'in the middle' | 'at its end'

type Track = {
  readonly page: Page; stop(): void; muted_set(muted: boolean): void; lost(): void
}

export class Microphone {
  readonly speaking = new Speaking()
  readonly tracks = new Set<Track>()
  // Pages whose own measure of sound gives only noughts, though recorders hear the microphone.
  readonly deaf = new WeakSet<Page>()
  reads: Way = 'well'
  calls: Way = 'well'
  // How often anything happened to it but that somebody talks or rests.
  changes = 0
  private state = { hearing: 'speech' as Hearing, words: '', talking: true, muted: false }

  // What its browser records.
  format: Format
  fails: Failing | null = null

  constructor(private readonly elapsed_ms: () => number, kind: FileKind) {
    this.format = formats[kind === 'webm' ? 'WebM as Chrome has it' : 'MP4 as Safari has it']
    this.speaking.from(0, '')
  }

  private set(more: Partial<Microphone['state']>): void {
    Object.assign(this.state, more)
    const { words } = this.state
    const now = { voice: words, room: '', none: null }[this.holds]
    this.speaking.from(this.elapsed_ms(), now)
  }

  // How the recorder that is started now fails, if it does.
  fails_now(): Failing | null {
    const { fails } = this
    this.fails = null
    if (fails !== null) this.changes += 1
    return fails
  }

  get holds(): Loudness {
    const { hearing, words, talking, muted } = this.state
    if (muted || hearing === 'nought') return 'none'
    return hearing === 'quiet' || !talking || words === '' ? 'room' : 'voice'
  }

  get hearing(): Hearing {
    return this.state.hearing
  }
  set hearing(hearing: Hearing) {
    if (hearing !== this.state.hearing) this.changes += 1
    this.set({ hearing })
  }

  // What the person at it says next, and whether they talk just now or rest.
  get words(): string {
    return this.state.words
  }
  set words(words: string) {
    this.set({ words })
  }
  set talking(talking: boolean) {
    this.set({ talking })
  }

  get muted(): boolean {
    return this.state.muted
  }

  // Another app or a call takes it: its sound stops for a while, or for good.
  taken(for_good: boolean): void {
    this.changes += 1
    if (!for_good) this.set({ muted: true })
    for (const track of [...this.tracks]) {
      if (for_good) track.lost()
      else track.muted_set(true)
    }
  }

  // How many microphones a page has open. Another page of the device may have its own.
  open_on(page: Page): number {
    return [...this.tracks].filter((track) => track.page === page).length
  }

  given_back(): void {
    if (this.state.muted) this.set({ muted: false })
    for (const track of this.tracks) track.muted_set(false)
  }

  // How loud a moment is, from 0 to 1.
  level(prng: Prng): number {
    return this.tracks.size === 0 ? 0 : loud_as(this.holds, prng)
  }
}

export type Sounds = { readonly prng: Prng; after(ms: number, run: () => void): void }

export function sounds_of(page: Page): Sounds {
  const { world, program } = page
  return {
    prng: prng_named(world.seed, `sound ${page.number}`),
    after: (ms, run) => void world.clock.after(ms, program, run),
  }
}

// What was set as `on…` is called, and then the listeners.
export function tell(window: PageWindow, on: EventTarget, name: string, more: object = {}): void {
  const event = Object.assign(new window.Event(name), more) as unknown as Event
  const own = (on as unknown as Record<string, unknown>)[`on${name}`]
  if (typeof own === 'function') window.__page.guarded(() => own.call(on, event))
  on.dispatchEvent(event)
}

const base = (window: PageWindow) => window.EventTarget as unknown as typeof EventTarget

// How loud a call would say the microphone is, once asked.
async function loud_in_call({ calls, holds }: Microphone, prng: Prng): Promise<number | null> {
  if (calls === 'never') return new Promise<never>(() => {})
  return calls === 'fails' ? null : loud_as(holds, prng)
}

function track_class(page: Page, window: PageWindow) {
  const { microphone } = page.device
  const { prng } = sounds_of(page)
  return class MediaStreamTrack extends base(window) {
    readonly kind = 'audio'
    readonly label = 'Microphone'
    readonly page = page
    readonly id = `track-${page.world.clock.elapsed_ms()}`
    readyState: 'live' | 'ended' = 'live'
    enabled = true
    muted = microphone.muted

    constructor() {
      super()
      microphone.tracks.add(this)
      loudness.set(this, () => loud_in_call(microphone, prng))
      page.program.on_end.add(() => this.stop())
    }

    stop(): void {
      this.readyState = 'ended'
      microphone.tracks.delete(this)
    }

    lost(): void {
      this.stop()
      page.world.clock.after(0, page.program, () => tell(window, this, 'ended'))
    }

    muted_set(muted: boolean): void {
      if (this.muted === muted) return
      this.muted = muted
      page.world.clock.after(0, page.program, () => tell(window, this, muted ? 'mute' : 'unmute'))
    }

    clone() {
      const copy = new MediaStreamTrack()
      if (this.readyState === 'ended') copy.stop()
      return copy
    }

    getSettings = () => ({ sampleRate: 48_000, echoCancellation: true, channelCount: 1 })
    getConstraints = () => ({})
    getCapabilities = () => ({})
    applyConstraints = async () => {}
  }
}

type PageTrack = InstanceType<ReturnType<typeof track_class>>

class Stream extends EventTarget {
  readonly id = 'stream'
  constructor(readonly tracks: PageTrack[]) {
    super()
  }
  get active(): boolean {
    return this.tracks.some(({ readyState }) => readyState === 'live')
  }
  getTracks = () => [...this.tracks]
  getAudioTracks = () => [...this.tracks]
  getVideoTracks = () => []
  clone = () => new Stream(this.tracks.map((track) => track.clone()))
}

export function microphone_make(page: Page, window: PageWindow): unknown {
  const { device } = page
  const { after, prng } = sounds_of(page)
  const { microphone } = device
  const Made = track_class(page, window)
  const wait = (ms: number) => new Promise<void>((done) => after(ms, done))
  const no = (name: string) => new window.DOMException('The microphone is not given.', name)
  let agreed = false
  const getUserMedia = async () => {
    await wait(1)
    // A page that is not on the screen is answered when it is again.
    for (let ms = 1000; !device.shows(page); ms = Math.min(60_000, ms * 2)) await wait(ms)
    if (microphone.hearing === 'none') throw no('NotFoundError')
    // Whoever agreed is asked no more on this page.
    if (device.microphone_allowed === 'prompt' && !agreed) {
      await wait(prng.between(300, 4000))
      if (!device.agrees) throw no('NotAllowedError')
      agreed = true
    }
    if (device.microphone_allowed === 'denied') throw no('NotAllowedError')
    await wait(microphone.hearing === 'late' ? prng.between(2000, 8000) : prng.between(20, 600))
    if (microphone.hearing === 'busy') throw no('NotReadableError')
    return new Stream([new Made()])
  }
  const inputs = [{ kind: 'audioinput', label: 'Microphone', deviceId: 'one', groupId: '' }]
  const enumerateDevices = async () => microphone.hearing === 'none' ? [] : inputs
  return Object.assign(new window.EventTarget(), { getUserMedia, enumerateDevices })
}

// What a recorder heard, up to when, and what of it was not handed over yet.
class Recorded {
  private held = ''
  private pieces = 0
  private readonly kind: FileKind
  private readonly begun_ms: number
  private heard_ms: number

  constructor(private readonly microphone: Microphone, private readonly computer: Computer) {
    this.kind = microphone.format.kind
    this.begun_ms = this.heard_ms = computer.clock.elapsed_ms()
  }

  hear(recording: boolean): void {
    const now_ms = this.computer.clock.elapsed_ms()
    if (recording) {
      // It hears nothing while its computer sleeps.
      for (const { at_ms, until_ms } of this.computer.sleeps) {
        if (until_ms <= this.heard_ms || at_ms >= now_ms) continue
        this.hold(at_ms)
        this.heard_ms = Math.min(until_ms, now_ms)
      }
      this.hold(now_ms)
    }
    this.heard_ms = now_ms
  }

  private hold(until_ms: number): void {
    if (until_ms > this.heard_ms) {
      this.held += this.microphone.speaking.text(this.heard_ms, until_ms)
    }
  }

  // One with nothing new in it is empty.
  piece() {
    const { held, pieces, begun_ms, heard_ms, kind } = this
    this.held = ''
    this.pieces += 1
    return held === '' && pieces > 0 ? []
      : [piece_make(kind, pieces === 0, heard_ms - begun_ms, held)]
  }
}

// Long enough to have shown that it records.
const fails_ms = 1700

const refused = (window: PageWindow, name: string) =>
  new window.DOMException('The recorder cannot do this now.', name)

// What a recorder does while it goes on: it hands over a piece now and then, and rests.
function recording_class(page: Page, window: PageWindow) {
  const { world: { clock }, program, device: { microphone } } = page
  return class Recording extends base(window) {
    state: 'inactive' | 'recording' | 'paused' = 'inactive'
    // Of a page that is open the browser is as it was when it was opened.
    readonly mimeType: string = microphone.format.says
    every_ms = 0
    turn = 0
    recorded = new Recorded(microphone, program.computer)

    next(): void {
      const turn = ++this.turn
      if (this.every_ms === 0) return
      clock.after(this.every_ms, program, () => {
        if (turn !== this.turn || this.state !== 'recording') return
        this.give()
        this.next()
      })
    }

    give(): void {
      this.recorded.hear(this.state === 'recording')
      const data = new Blob(this.recorded.piece(), { type: this.mimeType })
      tell(window, this, 'dataavailable', { data })
    }

    private changed(state: 'recording' | 'paused'): void {
      if (this.state === 'inactive') throw refused(window, 'InvalidStateError')
      this.recorded.hear(this.state === 'recording')
      this.state = state
      page.hearing[state === 'recording' ? 'add' : 'delete'](this)
    }

    pause = (): void => this.changed('paused')

    resume(): void {
      this.changed('recording')
      this.next()
    }
  }
}

export function recorder_class(page: Page, window: PageWindow) {
  const { world: { clock }, program, sounding, device: { microphone } } = page
  const { takes } = microphone.format
  return class MediaRecorder extends recording_class(page, window) {
    static isTypeSupported = (type: string) => takes.test(type) || type === ''
    private fails: Failing | null = null

    constructor(readonly stream: Stream, { mimeType = '' }: { mimeType?: string } = {}) {
      super()
      if (!MediaRecorder.isTypeSupported(mimeType)) throw refused(window, 'NotSupportedError')
    }

    start(every_ms = 0): void {
      if (this.state !== 'inactive' || !this.stream.active) {
        throw refused(window, 'InvalidStateError')
      }
      this.fails = microphone.fails_now()
      if (this.fails === 'at its start') throw refused(window, 'NotSupportedError')
      if (this.fails === 'in the middle') clock.after(fails_ms, program, () => this.stop())
      this.state = 'recording'
      page.hearing.add(this)
      sounding.recorders += 1
      this.every_ms = every_ms
      this.recorded = new Recorded(microphone, program.computer)
      for (const track of this.stream.tracks) track.addEventListener('ended', () => this.stop())
      this.next()
    }

    stop(): void {
      if (this.state === 'inactive') return
      this.recorded.hear(this.state === 'recording')
      this.state = 'inactive'
      page.hearing.delete(this)
      this.turn += 1
      sounding.recorders -= 1
      clock.after(20, program, () => {
        if (this.fails !== null) {
          tell(window, this, 'error', { error: refused(window, 'UnknownError') })
        }
        // What it had gathered is lost with it when it fails as it puts the file together.
        if (this.fails === 'at its end') this.recorded.piece()
        this.give()
        tell(window, this, 'stop')
      })
    }
  }
}
