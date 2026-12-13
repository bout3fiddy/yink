// Web Audio can go deaf after an app switch while MediaRecorder still hears every
// word. Read the file being made. A second recorder can fail independently, and
// cannot tell us what was said before it started.
import { levels_per_second } from '../shared/chat_voice'

export const heard_floor = 1e-4

export function samples_peak(samples: Float32Array): number {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  return peak
}

// The start of a file is not always decodable, even in a format the browser writes.
// Keep it for the next piece. A failed read says nothing about the sound.
async function recorded_levels(file: Blob) {
  try {
    const reader = new OfflineAudioContext(1, 1, 8000)
    const sound = await reader.decodeAudioData(await file.arrayBuffer())
    const samples = sound.getChannelData(0)
    const size = sound.sampleRate / levels_per_second
    const ticks = Math.floor(samples.length / size)
    const levels = Array.from({ length: ticks }, (_, at) => {
      const peak = samples_peak(samples.subarray(at * size, (at + 1) * size))
      return Math.sqrt(Math.min(1, peak))
    })
    return levels
  } catch {
    return null
  }
}

// Each recorder has its own file, including each phrase of a take. Only read when
// the meter needs help. One decode at a time, less often as the file grows (up to
// two minutes for chat, twenty seconds for a phrase). Only the header and all the
// pieces together make a file. The blobs themselves are shared with the sender.
export function recorder_watch(
  recorder: MediaRecorder,
  needed: () => boolean,
  arrived: () => void,
  read: (levels: number[] | null, bytes: number) => void,
) {
  const parts: Blob[] = []
  let busy = false
  let next = 0
  const piece = ({ data }: BlobEvent) => {
    if (data.size === 0) return

    arrived()
    parts.push(data)
    if (busy || parts.length < next || !needed()) return

    busy = true
    next = parts.length + 1 + Math.floor(parts.length / 30)
    const file = new Blob(parts, { type: recorder.mimeType })
    void recorded_levels(file).then((levels) => {
      busy = false
      if (needed()) read(levels, file.size)
    })
  }
  recorder.addEventListener('dataavailable', piece)
  return () => recorder.removeEventListener('dataavailable', piece)
}

// Changing echo cancellation makes WebKit reconfigure its capture unit on iOS
// (CoreAudioCaptureSource::settingsDidChange). Keep the track and the file intact.
// A device with fixed processing can decline. Never keep toggling it.
export function microphone_reset(stream: MediaStream) {
  const track = stream.getAudioTracks()[0]
  if (!track || track.readyState !== 'live') return

  const echo = track.getSettings().echoCancellation
  if (typeof echo !== 'boolean') return

  void track.applyConstraints({ echoCancellation: !echo }).catch(() => undefined)
}
