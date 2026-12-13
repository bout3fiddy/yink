// Only measurements of the file actually being recorded go to the log. Reading a
// second microphone track could keep it open after Discard if AudioContext.resume
// never settled, and a failed second recorder looked just like a silent first one.

import { voice_report_bytes_max, voice_report_path } from '../shared/chat_voice'
import { page_write } from './page_generation'

// A page sends a few reports at most: the first tries say all there is to say.
const reports_max = 3
let reports = 0

// When the page was last hidden and shown, and how often it has been hidden since it loaded.
const seen = { hidden: 0, hidden_at_ms: -1, shown_at_ms: -1 }

function seen_note(): void {
  if (document.visibilityState === 'hidden') {
    seen.hidden += 1
    seen.hidden_at_ms = performance.now()
  } else {
    seen.shown_at_ms = performance.now()
  }
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', seen_note)

type Report = Record<string, unknown>

const ago = (at_ms: number) => (at_ms < 0 ? null : Math.round(performance.now() - at_ms))
function track_facts(track: MediaStreamTrack | undefined): Report {
  if (track === undefined) return { none: true }

  const { sampleRate, channelCount, echoCancellation, autoGainControl } = track.getSettings()
  return {
    state: track.readyState,
    muted: track.muted,
    enabled: track.enabled,
    label: track.label.slice(0, 60),
    settings: { sampleRate, channelCount, echoCancellation, autoGainControl },
  }
}

function page_facts(context: AudioContext): Report {
  const session = (navigator as { audioSession?: { type?: string; state?: string } }).audioSession
  const standalone = (navigator as { standalone?: boolean }).standalone === true
  return {
    since_load_ms: Math.round(performance.now()),
    hidden_times: seen.hidden,
    hidden_ago_ms: ago(seen.hidden_at_ms),
    shown_ago_ms: ago(seen.shown_at_ms),
    visible: document.visibilityState,
    context: { state: context.state, rate: context.sampleRate, time: context.currentTime },
    session: session === undefined ? null : { type: session.type, state: session.state },
    standalone,
    agent: navigator.userAgent.slice(0, 200),
  }
}

export async function voice_report(
  stream: MediaStream,
  context: AudioContext,
  recording: { bytes: number; peak: number | null },
): Promise<void> {
  if (reports >= reports_max) return

  reports += 1
  const report: Report = {
    report: reports,
    track: track_facts(stream.getAudioTracks()[0]),
    page: page_facts(context),
    recording,
  }

  const body = JSON.stringify(report)

  if (new TextEncoder().encode(body).byteLength > voice_report_bytes_max) return

  const headers = { 'content-type': 'application/json' }
  const init = { method: 'POST', headers, body, cache: 'no-store' } as const
  await page_write(voice_report_path, init).catch(() => undefined)
}
