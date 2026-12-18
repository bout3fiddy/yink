// What the send that happens by itself (`auto_send.ts`) hears. Whatever records, a take or the
// chat, its microphone is also heard here while the flag is on, and given a tenth of a second at
// a time to the models on this computer (tools/auto_send.py). While they are away, or where the
// page's sound does not reach them, the recorder's own loudness still says when the voice rests:
// then nothing is known of what was asked, and every rest is a patient one. With the flag off
// nothing is heard at all.

import { board_query } from '../shared/board_session'
import { levels_per_second } from '../shared/chat_voice'
import { speech_of } from '../shared/take'
import { page_write, reply_unused } from './page_generation'
import { bytes_base64 } from './picture_attach'

export type Heard = {
  readonly quiet: number
  readonly speaking: boolean
  // How likely the speaker has finished their turn, heard at their last rest by the model;
  // null while it is away or has not yet been asked.
  readonly done: number | null
  readonly words: string
}

export type ScopeEar = {
  tap(stream: MediaStream, live: () => boolean, levels: readonly number[]): () => void
  heard(): Heard | null
  forget(): void
}

export type EarHost = {
  readonly session: string
  readonly signal: () => AbortSignal
  now_ms(): number
  every(ms: number, run: () => void): () => void
}

const noop = () => undefined

type Answer = Heard & { readonly ready: boolean }
type Loudness = { readonly levels: readonly number[]; from: number }

const rate = 16_000
const post_ms = 100
const samples_held_max = rate * 5
const path = '/api/autosend'
const away_wait_ms = 2000
// The microphone's own rate, brought to 16 kHz in the worklet: an iPad's context at 16 kHz
// gave the models nothing (2026-12-17), so the context keeps the device's rate.
const processor = `registerProcessor('auto-ear', class extends AudioWorkletProcessor {
  constructor() {
    super()
    this.step = sampleRate / ${rate}
    this.at = 0
  }
  process([[sound]]) {
    if (!sound) return true
    const out = []
    for (; this.at < sound.length; this.at += this.step) {
      const i = Math.floor(this.at)
      const next = i + 1 < sound.length ? sound[i + 1] : sound[i]
      out.push(sound[i] + (next - sound[i]) * (this.at - i))
    }
    this.at -= sound.length
    if (out.length > 0) this.port.postMessage(Float32Array.from(out))
    return true
  }
})`

// The voice by its loudness alone: whether something was said, and how long it has rested.
export function heard_levels(levels: readonly number[]): Heard | null {
  const last = speech_of(levels, levels_per_second).lastIndexOf(true)

  if (last < 0) return null

  const quiet = (levels.length - 1 - last) / levels_per_second
  return { quiet, speaking: quiet < 0.3, done: null, words: '…' }
}

class Ear {

  // The chats waiting to hear, the newest last: a sheet over a board opens after it. Each keeps
  // the loudness its recorder measures, and how much of it belongs to messages already sent.
  private readonly open_for: { readonly session: string; loudness: Loudness | null }[] = []
  private said: Answer | null = null

  // Whether sound has come this way: an iPad's page may be given only noughts (`voice_record.ts`).
  private hears = false
  private sound: Int16Array[] = []
  private taken = false
  private posting = false
  private timer = 0
  private away_until = 0
  private taps = 0
  // What wakes each tap's sound, should Safari suspend it: closing one leaves the others.
  private readonly wakes = new Set<() => void>()

  // Made as the page loads, also over plain http, where a browser gives no `randomUUID`.
  private readonly page = crypto.getRandomValues(new Uint32Array(4)).join('-')

  private get session(): string | null {
    return this.open_for.at(-1)?.session ?? null
  }

  // The newest recorder is heard: closing a chat leaves the one underneath hearing its own.
  private get loudness(): Loudness | null {
    return this.open_for.reduce<Loudness | null>((under, { loudness }) => loudness ?? under, null)
  }

  // Opens for a chat, and gives what shuts it for that chat alone.
  open(session: string): () => void {
    const mine = { session, loudness: null }
    if (this.open_for.length === 0) {
      this.timer = window.setInterval(() => void this.post(), post_ms)
    }
    this.open_for.push(mine)
    this.forget()
    void this.give(new Int16Array(0))
    return () => {
      this.open_for.splice(this.open_for.indexOf(mine), 1)
      // A chat closing on top of another leaves its speech behind, where the one underneath
      // would hear it as its own. Forget it, as a chat does whose message has just gone.
      this.forget()
      if (this.open_for.length > 0) return

      window.clearInterval(this.timer)
      this.sound = []
      this.said = null
    }
  }

  heard = (): Heard | null =>
    this.said?.ready && this.hears ? this.said
    : this.loudness && this.taps > 0 ? heard_levels(this.loudness.levels.slice(this.loudness.from))
    : null

  // The message has gone: what was heard is its, and the next begins.
  forget(): void {
    this.taken = true
    this.said = null
    for (const { loudness } of this.open_for) {
      if (loudness) loudness.from = loudness.levels.length
    }
  }

  // Hears a microphone something else opened for a chat, until told to stop.
  tap(
    stream: MediaStream,
    live: () => boolean,
    levels: readonly number[],
    session: string,
  ): () => void {
    const top = this.open_for.at(-1)
    if (top === undefined) return () => undefined

    // A microphone in the place of another adds to the same loudness (`microphone_heal.ts`),
    // also under a chat opened over its own. A recording begun again under a sheet, as a take
    // is, is its own chat's: the sheet closing does not take it along (Ear's Audible).
    if (!this.open_for.some(({ loudness }) => loudness?.levels === levels)) {
      const own = this.open_for.filter((chat) => chat.session === session).at(-1) ?? top
      own.loudness = { levels, from: 0 }
    }
    this.taps += 1
    const unlisten = this.listen(stream, live)
    return () => {
      unlisten()
      this.taps -= 1
    }
  }

  private listen(stream: MediaStream, live: () => boolean): () => void {
    if (typeof AudioWorkletNode === 'undefined') return () => undefined

    const context = new AudioContext()
    const wake = () => {
      if (context.state === 'suspended') void context.resume().catch(() => undefined)
    }
    this.wakes.add(wake)
    const begin = async () => {
      const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }))
      await context.audioWorklet.addModule(url)
      URL.revokeObjectURL(url)
      const node = new AudioWorkletNode(context, 'auto-ear')
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (!live()) return

        this.sound.push(Int16Array.from(data, (v) => Math.max(-1, Math.min(1, v)) * 32767))
      }
      // Safari runs only what reaches the speaker: a silent path keeps the worklet running.
      const silent = context.createGain()
      silent.gain.value = 0
      context.createMediaStreamSource(stream).connect(node).connect(silent)
      silent.connect(context.destination)
      await context.resume()
    }

    // Closed while it opens, or a browser that cannot: the loudness is all there is.
    begin().catch(() => undefined)
    return () => {
      this.wakes.delete(wake)
      void context.close()
    }
  }

  private async post(): Promise<void> {
    for (const wake of this.wakes) wake()
    if (this.posting || this.sound.length === 0 || performance.now() < this.away_until) return

    const parts = this.sound.splice(0)
    const whole = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
      whole.set(part, at)
      at += part.length
    }
    this.hears = whole.some((sample) => sample !== 0)
    this.posting = true
    await this.give(whole.slice(-samples_held_max))
    this.posting = false
  }

  // Gives the models some sound, or none: asked with none as the board opens, they are started.
  private async give(sound: Int16Array): Promise<void> {
    const { session, taken } = this
    if (session === null) return

    this.taken = false
    try {
      const response = await page_write(`${path}?${board_query(session)}`, {
        method: 'POST',
        body: JSON.stringify({
          page: this.page,
          taken,
          sound: bytes_base64(new Uint8Array(sound.buffer)),
        }),
        headers: { 'content-type': 'application/json' },
      })
      if (!response.ok) {
        reply_unused(response)
        throw new Error('The models are away.')
      }
      const answer = (await response.json()) as Answer

      // An answer asked for before the message went speaks of words already sent.
      if (!this.taken && !taken) this.said = answer
    } catch (error) {
      if (!(error instanceof Error)) throw error

      this.said = null
      this.taken ||= taken
      this.away_until = performance.now() + away_wait_ms
    }
  }
}

export const ear = new Ear()

// One ear per open chat scope: owns its audio worklets, wake callbacks, loudness buffer and
// server stream identity. Pausing or closing the scope stops and clears all of them together.
export class ChatEar implements ScopeEar {
  private loudness: Loudness | null = null
  private said: Answer | null = null
  private hears = false
  private sound: Int16Array[] = []
  private taken = false
  private posting = false
  private away_until = 0
  private taps = 0
  private epoch = 0
  private active = false
  private stop_timer: () => void = noop
  private readonly wakes = new Set<() => void>()
  private readonly untaps = new Set<() => void>()
  // One identity per open chat, also over plain http where a browser gives no `randomUUID`.
  private readonly page = crypto.getRandomValues(new Uint32Array(4)).join('-')

  constructor(private readonly host: EarHost) {}

  start(): void {
    if (this.active || this.host.signal().aborted) return

    this.active = true
    this.stop_timer = this.host.every(post_ms, () => void this.post())
    void this.give(new Int16Array(0))
  }

  pause(): void {
    if (!this.active) return

    this.active = false
    this.epoch += 1
    this.stop_timer()
    this.stop_timer = noop
    for (const untap of [...this.untaps]) untap()
    this.wakes.clear()
    this.sound = []
    this.said = null
    this.loudness = null
    this.hears = false
    this.taken = true
    this.posting = false
    this.taps = 0
  }

  heard = (): Heard | null =>
    !this.active ? null
    : this.said?.ready && this.hears ? this.said
    : this.loudness && this.taps > 0 ? heard_levels(this.loudness.levels.slice(this.loudness.from))
    : null

  forget(): void {
    this.epoch += 1
    this.taken = true
    this.said = null
    this.sound = []
    if (this.loudness) this.loudness.from = this.loudness.levels.length
  }

  tap(stream: MediaStream, live: () => boolean, levels: readonly number[]): () => void {
    if (!this.active) return noop

    if (this.loudness === null) {
      this.loudness = { levels, from: 0 }
    } else if (this.loudness.levels !== levels) {
      // Fresh recording: clear earlier loudness and retire any reply from the previous one.
      this.loudness = { levels, from: 0 }
      this.epoch += 1
      this.said = null
      this.taken = true
      this.sound = []
    }
    this.taps += 1
    let closed = false
    const unlisten = this.listen(stream, live)
    const untap = () => {
      if (closed) return
      closed = true
      this.untaps.delete(untap)
      unlisten()
      this.taps -= 1
    }
    this.untaps.add(untap)
    return untap
  }

  private listen(stream: MediaStream, live: () => boolean): () => void {
    if (typeof AudioWorkletNode === 'undefined') return noop

    const sig = this.host.signal()
    const context = new AudioContext()
    let closed = false
    let node: AudioWorkletNode | null = null
    const wake = () => {
      if (!closed && !sig.aborted && context.state === 'suspended') {
        void context.resume().catch(() => undefined)
      }
    }
    this.wakes.add(wake)
    const begin = async () => {
      const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }))
      try {
        await context.audioWorklet.addModule(url)
      } finally {
        URL.revokeObjectURL(url)
      }
      if (closed || sig.aborted) return

      node = new AudioWorkletNode(context, 'auto-ear')
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (closed || sig.aborted || !live()) return

        this.sound.push(Int16Array.from(data, (v) => Math.max(-1, Math.min(1, v)) * 32767))
      }
      // Safari runs only what reaches the speaker: a silent path keeps the worklet running.
      const silent = context.createGain()
      silent.gain.value = 0
      context.createMediaStreamSource(stream).connect(node).connect(silent)
      silent.connect(context.destination)
      await context.resume()
    }
    begin().catch(() => undefined)
    return () => {
      closed = true
      this.wakes.delete(wake)
      if (node !== null) node.port.onmessage = null
      void context.close()
    }
  }

  private async post(): Promise<void> {
    for (const wake of this.wakes) wake()
    if (this.posting || this.sound.length === 0 || this.host.now_ms() < this.away_until) return

    const sig = this.host.signal()
    const parts = this.sound.splice(0)
    const whole = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
      whole.set(part, at)
      at += part.length
    }
    this.hears = whole.some((sample) => sample !== 0)
    this.posting = true
    await this.give(whole.slice(-samples_held_max))
    if (!sig.aborted) this.posting = false
  }

  private async give(sound: Int16Array): Promise<void> {
    const sig = this.host.signal()
    if (sig.aborted) return

    const epoch = this.epoch
    const { taken } = this
    this.taken = false
    try {
      const response = await page_write(`${path}?${board_query(this.host.session)}`, {
        method: 'POST',
        body: JSON.stringify({
          page: this.page,
          taken,
          sound: bytes_base64(new Uint8Array(sound.buffer)),
        }),
        headers: { 'content-type': 'application/json' },
        signal: sig,
      })
      if (sig.aborted) return reply_unused(response)

      if (!response.ok) {
        reply_unused(response)
        throw new Error('The models are away.')
      }
      const answer = (await response.json()) as Answer
      if (sig.aborted || this.epoch !== epoch) return

      if (!taken) this.said = answer
    } catch (error) {
      if (!(error instanceof Error)) throw error
      if (sig.aborted) return

      if (this.epoch === epoch) this.said = null
      this.taken ||= taken
      this.away_until = this.host.now_ms() + away_wait_ms
    }
  }
}
