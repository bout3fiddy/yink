// What the page knew of a microphone that gave it only silence, and what two other ways of
// hearing that microphone heard, told to the Mac's log (`server/http_voice_report.ts`): only
// the phone can say which part went quiet, the microphone itself or the page's sound. Its first
// reports (2026-12-13) found the page's sound deaf and the microphone heard, which the meter now
// works around (`voice_record.ts`); one is sent where both are silent.

import { voice_report_bytes_max, voice_report_path } from '../shared/chat_voice'
import { page_write, reply_unused } from './page_generation'
import { recorder_samples, samples_peak, type DecodeOrphans } from './voice_heard'

// A page sends a few reports at most: the first tries say all there is to say.
const reports_max = 3
const listen_ms = 1200
let reports = 0

function reporting(body?: string) {
  if (body === undefined) return reports >= reports_max ? 'disabled' : 'probing'
  const bytes = new TextEncoder().encode(body).byteLength
  return bytes > voice_report_bytes_max ? 'oversized' : 'reporting'
}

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
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))
const error_name = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 160) : String(error)

function audio_context(): typeof AudioContext {
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  )
}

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

// The loudest sample a new sound context hears of the stream in a moment, and how it stood.
async function context_heard(stream: MediaStream): Promise<Report> {
  const context = new (audio_context())()

  try {
    // Safari never answers where no press allows sound, as once another microphone has opened.
    await Promise.race([context.resume().catch(() => undefined), wait(listen_ms)])
    const analyser = context.createAnalyser()
    context.createMediaStreamSource(stream).connect(analyser)
    analyser.connect(context.createMediaStreamDestination())
    const wave = new Float32Array(analyser.fftSize)
    let peak = 0

    for (let at = 0; at < listen_ms; at += 100) {
      await wait(100)
      analyser.getFloatTimeDomainData(wave)
      for (const sample of wave) peak = Math.max(peak, Math.abs(sample))
    }

    return { state: context.state, rate: context.sampleRate, peak }
  } catch (error) {
    return { error: error_name(error) }
  } finally {
    void context.close().catch(() => undefined)
  }
}

async function report_samples(copy: MediaStream, orphans?: DecodeOrphans) {
  if (orphans === undefined) return recorder_samples(copy, listen_ms)
  const slot = orphans.try_claim()
  if (slot === null) return null
  try {
    return await recorder_samples(copy, listen_ms, undefined, undefined, slot.orphan)
  } finally {
    slot.finish()
  }
}

// Tells the Mac, once the meter has found this microphone silent, the page's sound context and
// the recorder alone alike. Listens to a copy of the track, so a recording ended meanwhile takes
// nothing away.
export async function voice_report(
  stream: MediaStream,
  context: AudioContext,
  orphans?: DecodeOrphans,
): Promise<void> {
  if (reporting() === 'disabled') return

  reports += 1
  const copy = stream.clone()
  const report: Report = {
    report: reports,
    track: track_facts(stream.getAudioTracks()[0]),
    page: page_facts(context),
  }

  try {
    report.inputs = (await navigator.mediaDevices.enumerateDevices())
      .filter((device) => device.kind === 'audioinput')
      .map((device) => device.label.slice(0, 40))
    report.copy = track_facts(copy.getAudioTracks()[0])
    report.new_context = await context_heard(copy)
    const heard = await report_samples(copy, orphans)
    report.recorder_alone =
      heard === null ? null : { bytes: heard.bytes, peak: samples_peak(heard.samples) }
  } finally {
    for (const track of copy.getTracks()) track.stop()
  }

  const body = JSON.stringify(report)

  if (reporting(body) !== 'reporting') return

  const headers = { 'content-type': 'application/json' }
  const init = { method: 'POST', headers, body, cache: 'no-store' } as const
  await page_write(voice_report_path, init).then(reply_unused, () => undefined)
}

// Tells the Mac which way mended a microphone that gave nothing, how many were tried, and how
// long it took: only the person's own devices can say which is worth trying first.
export function voice_healed(way: Report, tries: number, took_ms: number): void {
  if (reporting() === 'disabled') return

  reports += 1
  const page = { hidden_times: seen.hidden, shown_ago_ms: ago(seen.shown_at_ms) }
  const report = { report: reports, healed: way, tries, took_ms: Math.round(took_ms), page }
  const headers = { 'content-type': 'application/json' }
  const init = { method: 'POST', headers, body: JSON.stringify(report), cache: 'no-store' } as const
  void page_write(voice_report_path, init).then(reply_unused, () => undefined)
}
