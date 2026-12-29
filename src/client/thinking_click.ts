import { assert } from '../shared/assert'

const tick_s = 0.018
const tick_gain = 0.22
const band_hz = 3400

let context: AudioContext | null = null
let noise: AudioBuffer | null = null

export function click_wake() {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return

  context ??= new AudioContext()
  if (context.state === 'suspended') void context.resume()
  noise ??= noise_made(context)
}

export function click_play(strong = false) {
  if (context === null || noise === null || context.state !== 'running') return

  const at = context.currentTime
  const source = context.createBufferSource()
  const band = context.createBiquadFilter()
  const gain = context.createGain()
  source.buffer = noise
  band.type = 'bandpass'
  band.frequency.value = strong ? band_hz * 0.7 : band_hz
  band.Q.value = 3
  gain.gain.setValueAtTime(strong ? tick_gain * 1.4 : tick_gain, at)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + tick_s)
  source.connect(band).connect(gain).connect(context.destination)
  source.start(at)
  source.stop(at + tick_s + 0.005)
}

function noise_made(audio: AudioContext): AudioBuffer {
  const length = Math.ceil(audio.sampleRate * (tick_s + 0.005))
  const buffer = audio.createBuffer(1, length, audio.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let i = 0; i < length; i++) {
    samples[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length / 5))
  }
  assert(samples.length === length, 'the tick is as long as asked')
  return buffer
}
