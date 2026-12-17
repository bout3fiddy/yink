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

type Answer = Heard & { readonly ready: boolean }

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

  // The chats waiting to hear, the newest last: a sheet over a board opens after it.
  private readonly open_for: { readonly session: string }[] = []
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

  // The loudness the recorder measures, and how much of it belongs to messages already sent.
  private loudness: { readonly levels: readonly number[]; from: number } | null = null

  // Made as the page loads, also over plain http, where a browser gives no `randomUUID`.
  private readonly page = crypto.getRandomValues(new Uint32Array(4)).join('-')

  private get session(): string | null {
    return this.open_for.at(-1)?.session ?? null
  }

  // Opens for a chat, and gives what shuts it for that chat alone.
  open(session: string): () => void {
    const mine = { session }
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
      this.loudness = null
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
    if (this.loudness) this.loudness.from = this.loudness.levels.length
  }

  // Hears a microphone something else opened, until told to stop.
  tap(stream: MediaStream, live: () => boolean, levels: readonly number[]): () => void {
    if (this.session === null) return () => undefined

    // A microphone in the place of another adds to the same loudness (`microphone_heal.ts`).
    if (this.loudness?.levels !== levels) this.loudness = { levels, from: 0 }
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
