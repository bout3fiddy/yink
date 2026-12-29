import { assert } from '../shared/assert'
import { script_tones_max, type Tone } from '../shared/board_script'

export type Audio = Pick<
  AudioContext,
  | 'state'
  | 'currentTime'
  | 'destination'
  | 'resume'
  | 'createGain'
  | 'createOscillator'
  | 'createDynamicsCompressor'
>

type Voice = { readonly oscillator: OscillatorNode; readonly level: GainNode }

const level_all = 0.5
const attack_seconds = 0.01
const release_seconds = 0.03

function audio_make(): Audio | null {
  const Context =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  return Context === undefined ? null : new Context()
}

type Session = { type: string }
const session_now = (): Session | undefined =>
  (globalThis.navigator as { audioSession?: Session } | undefined)?.audioSession

export function session_say(sounding: boolean, session = session_now()): void {
  if (session === undefined) return

  if (sounding && session.type === 'auto') session.type = 'playback'

  if (!sounding && session.type === 'playback') session.type = 'auto'
}

type Output =
  | { phase: 'silent' }
  | { phase: 'ready' | 'waking'; audio: Audio; out: AudioNode }

export class Tones {
  private output: Output = { phase: 'silent' }
  private readonly voices = new Map<string, Set<Voice>>()

  constructor(
    private readonly make: () => Audio | null = audio_make,
    private readonly say: (sounding: boolean) => void = session_say,
  ) {}

  wake(): void {
    if (this.output.phase === 'silent') {
      const audio = this.make()
      if (!audio) return

      const limiter = audio.createDynamicsCompressor()
      const out = audio.createGain()
      out.gain.value = level_all
      out.connect(limiter).connect(audio.destination)
      this.output = { phase: 'ready', audio, out }
    }

    const output = this.output
    if (output.audio.state !== 'suspended' || output.phase === 'waking') return

    const woken = () => {
      output.phase = 'ready'
    }
    output.phase = 'waking'
    void output.audio.resume().then(woken, woken)
  }

  play(owner: string, tone: Tone, fade?: number): boolean {
    const held = this.voices.get(owner) ?? new Set<Voice>()
    assert(tone.for > 0 && tone.gain >= 0 && tone.gain <= 1, 'a tone is checked before it sounds')
    assert(fade === undefined || fade > 0, 'a fade takes time')

    if (this.output.phase === 'silent') return false
    const { audio, out, phase } = this.output
    if (audio.state !== 'running' && phase !== 'waking') return false

    if (held.size >= script_tones_max) return false

    this.say(true)
    const begin = audio.currentTime + tone.at
    const end = begin + tone.for
    const edge = Math.min(tone.for / 4, attack_seconds)
    const tail = Math.min(tone.for - edge, fade ?? Math.min(tone.for / 4, release_seconds))
    const oscillator = audio.createOscillator()
    const level = audio.createGain()
    const voice = { oscillator, level }
    oscillator.type = tone.wave
    oscillator.frequency.value = tone.hz
    level.gain.setValueAtTime(0, begin)
    level.gain.linearRampToValueAtTime(tone.gain, begin + edge)
    level.gain.setValueAtTime(tone.gain, end - tail)
    level.gain.linearRampToValueAtTime(0, end)
    oscillator.connect(level).connect(out)
    oscillator.onended = () => this.ended(owner, voice)
    oscillator.start(begin)
    oscillator.stop(end)
    this.voices.set(owner, held.add(voice))
    assert(held.size <= script_tones_max, 'a script holds a bounded number of tones')
    return true
  }

  hush(owner: string): void {
    for (const voice of this.voices.get(owner) ?? []) {
      voice.oscillator.onended = null
      voice.level.disconnect()
      voice.oscillator.stop()
    }

    this.voices.delete(owner)
    assert(!this.voices.has(owner), 'a hushed script holds no tone')

    if (this.voices.size === 0) this.say(false)
  }

  held(owner: string): number {
    return this.voices.get(owner)?.size ?? 0
  }

  private ended(owner: string, voice: Voice): void {
    voice.level.disconnect()
    const held = this.voices.get(owner)
    held?.delete(voice)

    if (held?.size === 0) this.voices.delete(owner)

    if (this.voices.size === 0) this.say(false)
  }
}
