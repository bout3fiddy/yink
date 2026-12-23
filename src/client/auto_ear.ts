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
  elapsed_ms(): number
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

function samples_trim(parts: Int16Array[], samples: number): number {
  while (samples > samples_held_max) {
    const first = parts[0]!
    const excess = samples - samples_held_max
    if (first.length > excess) {
      parts[0] = first.slice(excess)
      return samples_held_max
    }
    parts.shift()
    samples -= first.length
  }
  return samples
}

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

// One ear per open chat scope: owns its audio worklets, wake callbacks, loudness buffer and
// server stream identity. Pausing or closing the scope stops and clears all of them together.
export class ChatEar implements ScopeEar {
  private loudness: Loudness | null = null
  private said: Answer | null = null
  private hears = false
  private sound: Int16Array[] = []
  private sound_samples = 0
  private sound_heard = false
  private waiting: Int16Array[] = []
  private waiting_samples = 0
  private waiting_heard = false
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
    this.audio_clear()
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
    this.audio_clear()
    if (this.loudness) this.loudness.from = this.loudness.levels.length
  }

  private sound_clear(): void {
    this.sound = []
    this.sound_samples = 0
    this.sound_heard = false
  }

  private waiting_clear(): void {
    this.waiting = []
    this.waiting_samples = 0
    this.waiting_heard = false
  }

  private audio_clear(): void {
    this.sound_clear()
    this.waiting_clear()
  }

  private sound_add(part: Int16Array): void {
    this.sound.push(part)
    this.sound_samples += part.length
    this.sound_heard ||= part.some((sample) => sample !== 0)
    this.sound_samples = samples_trim(this.sound, this.sound_samples)
  }

  private sound_move(): void {
    if (this.sound.length === 0) return

    const parts = this.sound
    const heard = this.sound_heard
    this.sound_clear()
    for (const part of parts) {
      this.waiting.push(part)
      this.waiting_samples += part.length
    }
    this.waiting_heard ||= heard
    this.waiting_samples = samples_trim(this.waiting, this.waiting_samples)
  }

  private waiting_take(): { parts: Int16Array[]; heard: boolean } {
    const parts = this.waiting
    const heard = this.waiting_heard
    this.waiting_clear()
    return { parts, heard }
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
      this.audio_clear()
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

    const context = new AudioContext()
    let closed = false
    let node: AudioWorkletNode | null = null
    const wake = () => {
      if (!closed && context.state === 'suspended') {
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
      if (closed) return

      node = new AudioWorkletNode(context, 'auto-ear')
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (closed || !live()) return

        this.sound_add(Int16Array.from(data, (v) => Math.max(-1, Math.min(1, v)) * 32767))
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
    this.sound_move()
    if (this.posting || this.waiting.length === 0) return
    if (this.host.elapsed_ms() < this.away_until) return

    const sig = this.host.signal()
    const { parts, heard } = this.waiting_take()
    const whole = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
      whole.set(part, at)
      at += part.length
    }
    this.hears = heard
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
      this.away_until = this.host.elapsed_ms() + away_wait_ms
    }
  }
}
