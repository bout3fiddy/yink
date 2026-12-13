// What the browser's recorder alone hears of a microphone: a moment recorded and read back, with
// no sound context between them. An iPhone back from another app gave the page's sound context
// only zeroes from a microphone its recorder heard plainly, a new context as much as the old,
// until the page was loaded again (2026-12-13: the phone's report, `voice_report.ts`, had the
// recorder hear a voice at half of full scale while the context heard nought).

import { levels_per_second } from '../shared/chat_voice'

const formats = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']

// Below this, the recorder heard nothing: an open microphone hears the room well above it.
export const heard_floor = 1e-4

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

// The samples of a moment of the stream as the recorder alone hears it, from a copy of its
// track, so a recording ended meanwhile loses nothing; null where the browser cannot say.
export async function recorder_samples(stream: MediaStream, ms: number) {
  const format = formats.find((type) => MediaRecorder.isTypeSupported(type))

  if (format === undefined) return null

  const copy = stream.clone()

  try {
    const recorder = new MediaRecorder(copy, { mimeType: format })
    const parts: Blob[] = []
    recorder.ondataavailable = (event) => parts.push(event.data)
    const stopped = new Promise((resolve) => (recorder.onstop = resolve))
    recorder.start()
    await wait(ms)
    recorder.stop()
    await stopped
    const file = new Blob(parts, { type: format })
    const reader = new OfflineAudioContext(1, 1, 44_100)
    const sound = await reader.decodeAudioData(await file.arrayBuffer())
    return { samples: sound.getChannelData(0), seconds: sound.duration, bytes: file.size }
  } catch {
    return null
  } finally {
    for (const track of copy.getTracks()) track.stop()
  }
}

export function samples_peak(samples: Float32Array): number {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  return peak
}

// A moment's samples as the meter's levels, one a tick, each the loudest of its part. The root
// lifts ordinary speech, which sits well below full scale, into view.
export function samples_levels(samples: Float32Array, seconds: number): number[] {
  const count = Math.max(1, Math.round(seconds * levels_per_second))
  const size = Math.ceil(samples.length / count)
  return Array.from({ length: count }, (_, at) => {
    const peak = samples_peak(samples.subarray(at * size, (at + 1) * size))
    return Math.sqrt(Math.min(1, peak))
  })
}

// Levels heard by the recorder alone, a moment at a time while the recording is live, each a
// moment late: given out one a tick, so the strip moves as it did. At most two seconds wait.
export function recorder_levels(stream: MediaStream, live: () => boolean, over: () => boolean) {
  const waiting: number[] = []
  const listen = async () => {
    while (!over()) {
      if (!live()) {
        await wait(100)
        continue
      }

      const heard = await recorder_samples(stream, 1000)

      if (heard === null) return

      waiting.push(...samples_levels(heard.samples, heard.seconds))
      waiting.splice(0, Math.max(0, waiting.length - 2 * levels_per_second))
    }
  }
  void listen()
  return () => waiting.shift() ?? 0
}
