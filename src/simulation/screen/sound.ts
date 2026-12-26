// What plays and measures sound. Nothing is heard: sounds begin and end by the clock, and a
// measure of the microphone tells how loud it is just now.

import type { PageWindow } from './dom'
import { loud_as, recorder_class, sounds_of, tell } from './microphone'
import type { Page } from './page'
import { moment_ms, moments_in } from './speaking'
import { plain_fetch } from './window'

const rate = 48_000
const resume_ms = 10
// Of sound read from a file only the loudness is asked, for which few samples do.
const read_rate = 8000
const slow_ms = [50, 6000] as const

class Param {
  value = 0
  setValueAtTime = () => this
  linearRampToValueAtTime = () => this
  exponentialRampToValueAtTime = () => this
  setTargetAtTime = () => this
  cancelScheduledValues = () => this
}

class SoundBuffer {
  private readonly samples: Float32Array<ArrayBuffer>
  constructor(
    readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number,
  ) {
    this.samples = new Float32Array(length)
  }
  get duration(): number {
    return this.length / this.sampleRate
  }
  getChannelData = () => this.samples
  copyToChannel = (from: Float32Array) => this.samples.set(from.subarray(0, this.length))
}

type NodeClass = ReturnType<typeof node_class>
type Sound = Record<string, unknown> & { buffer: SoundBuffer | null }

function node_class(page: Page, window: PageWindow) {
  const Base = window.EventTarget as unknown as typeof EventTarget
  const { clock } = page.world
  return class AudioNode extends Base {
    constructor(readonly context: unknown, more: object = {}) {
      super()
      Object.assign(this, more)
    }
    connect(to: unknown): unknown {
      return to
    }
    disconnect(): void {}
    private ended = false
    private end_at(ms: number): void {
      clock.after(Math.max(0, ms), page.program, () => {
        if (this.ended) return
        this.ended = true
        tell(window, this, 'ended')
      })
    }
    start(): void {
      const { buffer } = this as unknown as Sound
      if (buffer) this.end_at(buffer.duration * 1000)
    }
    stop(at_s = 0): void {
      const { currentTime } = this.context as { currentTime: number }
      this.end_at((at_s - currentTime) * 1000)
    }
  }
}

// Everything a sound goes through on its way, each made by the context it is of.
function nodes_make(Node: NodeClass, context: unknown, level: () => number) {
  return {
    createAnalyser: () => new Node(context, {
      fftSize: 2048, smoothingTimeConstant: 0.8, frequencyBinCount: 1024,
      getFloatTimeDomainData: (into: Float32Array) => {
        const loud = level()
        into.forEach((_, at) => (into[at] = at % 2 === 0 ? loud : -loud))
      },
      getByteFrequencyData: (into: Uint8Array) => into.fill(level() * 255),
    }),
    createMediaStreamSource: (mediaStream: unknown) => new Node(context, { mediaStream }),
    createMediaStreamDestination: () => new Node(context, { stream: null }),
    createGain: () => new Node(context, { gain: new Param() }),
    createOscillator: () =>
      new Node(context, { frequency: new Param(), detune: new Param(), type: 'sine' }),
    createBiquadFilter: () =>
      new Node(context,
        { frequency: new Param(), Q: new Param(), gain: new Param(), type: 'lowpass' }),
    createDynamicsCompressor: () => new Node(context, {
      threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(),
      release: new Param(),
    }),
    createBufferSource: () =>
      new Node(context, { buffer: null, playbackRate: new Param(), loop: false }),
    createBuffer: (channels: number, length: number, at: number) =>
      new SoundBuffer(channels, length, at),
  }
}

// A page's own work on sound as it comes (AudioWorklet): Yink's own text runs, given the loudness
// of the microphone a tenth of a second at a time and not in the many small parts of a browser.
const part_ms = 100
type Processor = { process(from: Float32Array[][], to: unknown[], more: object): boolean }
type Made = new () => Processor
type Port = { onmessage: ((event: { data: unknown }) => void) | null }

function worklet_class(page: Page, window: PageWindow, made: ReadonlyMap<string, Made>) {
  const Node = node_class(page, window)
  const { clock } = page.world
  const { microphone } = page.device
  const { prng } = sounds_of(page)
  return class AudioWorkletNode extends Node {
    readonly port: Port = { onmessage: null }

    constructor(context: { state: string }, name: string) {
      super(context)
      const Processor = made.get(name)
      if (Processor === undefined) throw new window.DOMException(name, 'InvalidStateError')
      const processor = Object.assign(new Processor(), {
        port: { postMessage: (data: unknown) => this.port.onmessage?.({ data }) },
      })
      const next = () => void clock.after(part_ms, page.program, () => {
        if (context.state === 'closed') return
        const loud = context.state === 'running' && !microphone.deaf.has(page)
          ? microphone.level(prng) : 0
        const sound = Float32Array.from({ length: rate * part_ms / 1000 },
          (_, at) => at % 2 === 0 ? loud : -loud)
        if (processor.process([[sound]], [], {})) next()
      })
      next()
    }
  }
}

// A module of such work names what it makes.
async function worklet_read(page: Page, url: string, made: Map<string, Made>): Promise<void> {
  const text = await (await plain_fetch(page, url)).text()
  const run = new Function('registerProcessor', 'AudioWorkletProcessor', 'sampleRate', text)
  run((name: string, Processor: Made) => made.set(name, Processor), class {}, rate)
}

// A browser lets a page make sound once somebody touched it, or while it records.
function context_class(page: Page, window: PageWindow, made: Map<string, Made>) {
  const Base = window.EventTarget as unknown as typeof EventTarget
  const Node = node_class(page, window)
  const { microphone } = page.device
  const { prng } = sounds_of(page)
  const now_s = () => page.world.clock.elapsed_ms() / 1000
  const allowed = () => page.touched || microphone.tracks.size > 0
  return class AudioContext extends Base {
    state: 'suspended' | 'running' | 'closed' = allowed() ? 'running' : 'suspended'
    readonly sampleRate = rate
    readonly baseLatency = 0.005
    readonly destination = new Node(this)
    readonly audioWorklet = { addModule: (url: string) => worklet_read(page, url, made) }
    private readonly begun_s = now_s()
    // One that only reads files is given its size, and ends by itself.
    private readonly lasts: boolean

    constructor(...given: unknown[]) {
      super()
      this.lasts = given.length < 3
      if (this.lasts) page.sounding.contexts += 1
      const level = () => microphone.deaf.has(page) ? 0 : microphone.level(prng)
      Object.assign(this, nodes_make(Node, this, level))
    }

    get currentTime(): number {
      return now_s() - this.begun_s
    }

    private closed_check(): void {
      if (this.state !== 'closed') return
      throw new window.DOMException('The context is closed.', 'InvalidStateError')
    }

    // Asked for before anybody touched the page, it waits until somebody has.
    async resume(): Promise<void> {
      this.closed_check()
      if (this.state === 'running') return
      if (!allowed()) await new Promise<void>((done) => void page.touch_waits.push(done))
      await new Promise<void>((done) =>
        void page.world.clock.after(resume_ms, page.program, done))
      this.state_set('running')
    }

    async suspend(): Promise<void> {
      this.closed_check()
      this.state_set('suspended')
    }

    async close(): Promise<void> {
      this.closed_check()
      this.state_set('closed')
    }

    private state_set(state: 'suspended' | 'running' | 'closed'): void {
      if (this.state === state || this.state === 'closed') return
      this.state = state
      if (state === 'closed' && this.lasts) page.sounding.contexts -= 1
      tell(window, this, 'statechange')
    }

    decodeAudioData = (bytes: ArrayBuffer) => sound_read(page, window, bytes)
  }
}

const is_sound = (bytes: Buffer) => bytes.toString('latin1', 4, 8) === 'ftyp' ||
  bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))

async function sound_read(
  page: Page, window: PageWindow, given: ArrayBuffer,
): Promise<SoundBuffer> {
  const { prng } = sounds_of(page)
  const { reads } = page.device.microphone
  const bytes = Buffer.from(given.slice(0))
  page.sounding.reads += 1
  if (reads === 'never') return new Promise<never>(() => {})
  const ms = reads === 'slow' ? prng.between(...slow_ms) : 5
  await new Promise<void>((done) => void page.world.clock.after(ms, page.program, done))
  page.sounding.reads -= 1
  if (reads === 'fails' || !is_sound(bytes)) {
    throw new window.DOMException('Decoding failed.', 'EncodingError')
  }
  const moments = moments_in(bytes)
  const each = read_rate * moment_ms / 1000
  const sound = new SoundBuffer(1, Math.max(1, moments.length * each), read_rate)
  moments.forEach(({ holds }, at) =>
    sound.getChannelData().fill(loud_as(holds, prng), at * each, (at + 1) * each))
  return sound
}

export function sound_fill_in(page: Page, window: PageWindow): void {
  const made = new Map<string, Made>()
  const Context = context_class(page, window, made)
  Object.assign(window, {
    // Browsers have it on safe pages alone.
    ...(page.device.secure ? { AudioWorkletNode: worklet_class(page, window, made) } : {}),
    AudioContext: Context, OfflineAudioContext: Context,
    MediaRecorder: recorder_class(page, window),
  })
}
