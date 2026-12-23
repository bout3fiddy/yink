// What the browser's recorder alone hears of a microphone: a moment recorded and read back, with
// no sound context between them. An iPhone back from another app gave the page's sound context
// only zeroes from a microphone its recorder heard plainly, a new context as much as the old,
// until the page was loaded again (2026-12-13: the phone's report, `voice_report.ts`, had the
// recorder hear a voice at half of full scale while the context heard nought).

import { assert } from '../shared/assert'
import { levels_per_second } from '../shared/chat_voice'

const formats = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm']

// Below this, the recorder heard nothing: an open microphone hears the room well above it.
export const heard_floor = 1e-4

// The meter's ticks the page's sound context may hear nothing before the recorder alone is
// listened to beside it. An open microphone is never at nought for this long.
export const deaf_ticks_max = 2

// The ticks in a row neither may hear anything before the person is told: three seconds, longer
// than a microphone takes to wake.
export const silent_ticks_max = 3 * levels_per_second

// What the meter hears, in ticks in a row: how long its sound context has heard nothing, and how
// long nothing at all has been heard.
export type Hearing = { readonly deaf: number; readonly unheard: number }

export const hearing_none: Hearing = { deaf: 0, unheard: 0 }

// Where the context is taken to be deaf from the first, until it hears.
export const hearing_deafened: Hearing = { deaf: deaf_ticks_max, unheard: 0 }

// Whether the recorder alone is listened to, and whether the person is told of no sound.
export const hearing_deaf = ({ deaf }: Hearing) => deaf >= deaf_ticks_max
export const hearing_silent = ({ unheard }: Hearing) => unheard >= silent_ticks_max

// A pause hears nothing: the context's deafness stands, and silence starts anew on resume.
export function hearing_paused(was: Hearing): Hearing {
  assert(was.unheard <= was.deaf, 'what the context hears is heard')
  return { deaf: was.deaf, unheard: 0 }
}

// A tick of the meter, with the loudest sample its context heard, or null where the context does
// not run, and whether the recorder alone has heard anything since the last tick. The bars were
// flat for the first seconds of 28 recordings (2026-12-11 to 17) whose voice was there from
// the first: the recorder was asked after two seconds, for a second, and then a second at a time.
// A page out of sight hears nothing, and is not counted silent.
export function hearing_tick(
  was: Hearing,
  loudest: number | null,
  recorder_heard: boolean,
  hidden: boolean,
): Hearing {
  assert(loudest === null || loudest >= 0, 'a sound is no quieter than none')
  assert(was.unheard <= was.deaf, 'what the context hears is heard')

  if (loudest !== null && loudest > 0) return hearing_none

  if (hidden) return was

  return { deaf: was.deaf + 1, unheard: recorder_heard ? 0 : was.unheard + 1 }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

// How long a stopped recorder or decoder has to answer before this clip is counted unreadable.
const read_ms_max = 2000

function within<T>(
  work: Promise<T>,
  ms: number,
  fallback: T,
  signal?: AbortSignal,
  on_abandon?: () => void,
): Promise<T> {
  if (signal?.aborted) {
    on_abandon?.()
    void work.catch(() => undefined)
    return Promise.resolve(fallback)
  }
  return new Promise((resolve) => {
    let settled = false
    const done = (value: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', give_up)
      resolve(value)
    }
    const give_up = () => {
      if (settled) return
      on_abandon?.()
      done(fallback)
    }
    const timer = setTimeout(give_up, ms)
    signal?.addEventListener('abort', give_up, { once: true })
    work.then(done, () => done(fallback))
  })
}

export type ClipSlot = {
  readonly orphan: () => () => void
  readonly finish: (on_orphan_settle?: () => void) => boolean
}

// Active and orphaned clip reads (Blob.arrayBuffer / decodeAudioData) shared across fallback
// restarts and recordings so in-flight and stalled decoders stay within the five-clip budget.
export function decode_orphans() {
  let used = 0
  const waiters = new Set<() => void>()
  const notify = () => { for (const wake of [...waiters]) wake() }
  const claim = (): ClipSlot => {
    assert(used < unread_max, 'in-flight and orphaned decoders stay within the clip budget')
    used += 1
    let [running, orphaned] = [true, false]
    let on_settle: (() => void) | null = null
    const release = () => {
      if (running || orphaned) return
      assert(used > 0, 'a settling clip was counted')
      used -= 1
      notify()
    }
    return {
      orphan: () => {
        assert(running && !orphaned, 'only a live clip can orphan its decoder once')
        orphaned = true
        let done = false
        return () => {
          if (done) return
          done = true
          orphaned = false
          const settled = on_settle
          on_settle = null
          settled?.()
          release()
        }
      },
      finish: (settled?: () => void) => {
        if (!running) return false
        running = false
        if (orphaned) { on_settle = settled ?? null; return true }
        release()
        return false
      },
    }
  }
  return {
    count: () => used,
    claim,
    try_claim: (): ClipSlot | null => (used < unread_max ? claim() : null),
    watch: (wake: () => void) => {
      waiters.add(wake)
      return () => { waiters.delete(wake) }
    },
  }
}

export type DecodeOrphans = ReturnType<typeof decode_orphans>

function decode_clip(
  file: Blob,
  read_limit_ms: number,
  signal?: AbortSignal,
  on_orphan?: () => () => void,
): Promise<AudioBuffer | null> {
  let [abandoned, settled] = [false, false]
  let release = () => {}
  const settle = () => {
    if (settled) return
    settled = true
    release()
  }
  const decoded = file
    .arrayBuffer()
    .then((bytes) =>
      abandoned || signal?.aborted
        ? null
        : new OfflineAudioContext(1, 1, 44_100).decodeAudioData(bytes),
    )
    .then(
      (sound) => { settle(); return sound },
      (error) => { settle(); throw error },
    )
  return within(decoded, read_limit_ms, null, signal, () => {
    if (settled || abandoned) return
    abandoned = true
    if (on_orphan !== undefined) release = on_orphan()
  })
}

// The samples of a moment of the stream as the recorder alone hears it, from a copy of its
// track, so a recording ended meanwhile loses nothing; null where the browser cannot say.
export async function recorder_samples(
  stream: MediaStream,
  ms: number,
  read_limit_ms = read_ms_max,
  signal?: AbortSignal,
  on_orphan?: () => () => void,
) {
  if (signal?.aborted) return null
  const format = formats.find((type) => MediaRecorder.isTypeSupported(type))

  if (format === undefined) return null

  let copy: MediaStream | null = null
  let recorder: MediaRecorder | null = null
  const release = () => {
    if (copy === null) return
    const tracks = copy.getTracks()
    copy = null
    for (const track of tracks) track.stop()
  }
  const cancel = () => {
    const active = recorder
    recorder = null
    try {
      if (active !== null && active.state !== 'inactive') active.stop()
    } catch {}
    release()
  }
  signal?.addEventListener('abort', cancel, { once: true })

  try {
    copy = stream.clone()
    const active = (recorder = new MediaRecorder(copy, { mimeType: format }))
    if (signal?.aborted) return null
    const parts: Blob[] = []
    active.ondataavailable = (event) => parts.push(event.data)
    const stopped = new Promise<boolean>((resolve) => {
      active.onstop = () => resolve(true)
      active.onerror = () => resolve(false)
    })
    active.start()
    await wait(ms, signal)
    if (signal?.aborted) return null
    if (active.state !== 'inactive') active.stop()
    if (!(await within(stopped, read_limit_ms, false, signal)) || signal?.aborted) return null
    const file = new Blob(parts, { type: format })
    const sound = await decode_clip(file, read_limit_ms, signal, on_orphan)
    if (sound === null || signal?.aborted) return null
    return { samples: sound.getChannelData(0), seconds: sound.duration, bytes: file.size }
  } catch {
    return null
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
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

// How long each clip of the recorder alone lasts. Safari gives a recorder's sound out no more
// often than once a second, whatever it is asked, but at once when it stops: so each clip is a
// recorder of its own, and the next begins before the last is read.
const clip_ms = 200

// At most this many levels wait: two clips, so the bars never fall further behind the voice.
const waiting_max = (2 * clip_ms * levels_per_second) / 1000

// After this many clips in a row that cannot be read, this browser cannot say what it hears.
const unread_max = 5

const sample_clip = (
  sample: typeof recorder_samples,
  stream: MediaStream,
  signal: AbortSignal,
  on_orphan: () => () => void,
) =>
  Promise.resolve()
    .then(() => (signal.aborted ? null : sample(stream, clip_ms, read_ms_max, signal, on_orphan)))
    .catch(() => null)

// Levels heard by the recorder alone while `live`, a clip late, given out one a tick. Between two
// clips the last level stands, for a clip's length at most, so the bars do not blink.
export function recorder_levels(
  stream: MediaStream,
  live: () => boolean,
  sample = recorder_samples,
  orphans = decode_orphans(),
) {
  const waiting: number[] = []
  const stopping = new AbortController()
  let [heard, unread, running, own, streak, last, stood, age] = [false, 0, 0, 0, 0, 0, 0, 0]
  let wake = () => {}
  const unwatch = orphans.watch(() => wake())
  const take = (
    clip: Awaited<ReturnType<typeof recorder_samples>>,
    made: number,
    slot: ClipSlot,
  ) => {
    assert(running > 0, 'a finished clip was running')
    running -= 1
    unread = clip === null ? unread + 1 : 0
    if (clip !== null || stopping.signal.aborted) {
      streak += 1; own = 0; slot.finish()
    } else {
      const at = streak
      if (slot.finish(() => { if (at === streak) own -= 1 })) own += 1
    }
    assert(unread <= unread_max, 'unread clips stay within the budget')
    assert(own <= unread && own <= orphans.count(), 'own orphans are counted in unread and total')
    if (clip !== null && made === age) {
      heard ||= samples_peak(clip.samples) > heard_floor
      waiting.push(...samples_levels(clip.samples, clip.seconds))
      waiting.splice(0, Math.max(0, waiting.length - waiting_max))
    }
    wake()
  }
  const listen = async () => {
    // Clips are read beside one another, and taken in the order they were recorded.
    let taken = Promise.resolve()
    try {
      while (!stopping.signal.aborted && unread < unread_max) {
        if (unread + orphans.count() - own >= unread_max) {
          await new Promise<void>((resolve) => { wake = () => { wake = () => {}; resolve() } })
          continue
        }
        if (live()) {
          running += 1
          const made = age
          const slot = orphans.claim()
          const clip = sample_clip(sample, stream, stopping.signal, slot.orphan)
          taken = taken.then(async () => take(await clip, made, slot))
        }
        await wait(clip_ms, stopping.signal)
      }
    } finally { unwatch() }
  }
  void listen()
  return {
    next: () => {
      const level = waiting.shift()
      stood = level === undefined ? stood + 1 : 0
      last = level ?? (stood > waiting_max / 2 ? 0 : last)
      return last
    },
    pause: () => { age += 1; waiting.length = 0; heard = false; last = stood = 0 },
    // Whether anything was heard since this was last asked.
    heard: () => { const was = heard; heard = false; return was },
    stop: () => { unwatch(); stopping.abort(); streak += 1; own = 0; wake() },
  }
}

// How often the browser's own reading is asked. It moves each tenth of a second.
const reading_ms = 25
// How long a WebRTC stats read has to answer before falling back to recorder clips.
const stats_ms_max = 1000
// Consecutive reports without a finite audio level before treating the call path as dead.
const missing_levels_max = 2

// The loudest finite media-source level in a stats report, or null if none carried one.
function stats_level(stats: RTCStatsReport): number | null {
  let peak: number | null = null
  for (const stat of stats.values()) {
    if (stat.type !== 'media-source') continue
    const level = stat.audioLevel
    if (typeof level === 'number' && Number.isFinite(level) && level >= 0) {
      peak = peak === null ? level : Math.max(peak, level)
    }
  }
  return peak
}

// How loud the browser itself says the microphone is, which it works out for a call: the first to
// hear a voice where the page's sound context is deaf, in about a tenth of a second. The call is
// between two ends in this page that are never told where to find each other, so it never
// connects, and no sound leaves the page. Null until it has heard something.
export function call_levels(stream: MediaStream, live: () => boolean = () => true) {
  const [track] = stream.getAudioTracks()
  let [over, loudest, hears, age, missing] = [false, 0, false, 0, 0]
  let ends: RTCPeerConnection[] = []
  const listen = async (track: MediaStreamTrack) => {
    const [here, there] = (ends = [new RTCPeerConnection(), new RTCPeerConnection()]) as [
      RTCPeerConnection,
      RTCPeerConnection,
    ]
    const sender = here.addTrack(track)
    await here.setLocalDescription()
    await there.setRemoteDescription(unfound(here.localDescription))
    await there.setLocalDescription()
    await here.setRemoteDescription(unfound(there.localDescription))

    while (!over) {
      const [was_live, made] = [live(), age]
      const stats = await within(sender.getStats(), stats_ms_max, null)
      if (stats === null) throw new Error('the call stats never answered')

      // Sound heard during or across a pause has no place in the recording's bars.
      if (!was_live || !live() || made !== age) {
        loudest = 0
        hears = false
        missing = 0
      } else {
        const level = stats_level(stats)
        if (level !== null) {
          missing = 0
          loudest = Math.max(loudest, level)
          hears ||= loudest > heard_floor
        } else if (++missing >= missing_levels_max) {
          missing = missing_levels_max
          loudest = 0
          hears = false
        }
      }
      await wait(reading_ms)
    }
  }
  const stop = () => {
    over = true
    for (const end of ends) end.close()
  }

  // A browser that makes no calls, or refuses this one, leaves the levels to the clips.
  if (track !== undefined && typeof RTCPeerConnection !== 'undefined') {
    listen(track).catch(() => stop())
  }

  return {
    // The loudest since this was last asked, as a level.
    next: () => {
      const level = hears && !over ? Math.sqrt(Math.min(1, loudest)) : null
      loudest = 0
      return level
    },
    pause: () => {
      age += 1
      loudest = missing = 0
      hears = false
    },
    stop,
  }
}

// One end's description without the addresses it could be found at.
function unfound(description: RTCSessionDescription | null): RTCSessionDescriptionInit {
  assert(description !== null, 'an end describes itself before the other hears of it')
  const lines = description.sdp.split('\r\n').filter((line) => !line.startsWith('a=candidate'))
  return { type: description.type, sdp: lines.join('\r\n') }
}

// What the meter hears without its sound context: the browser's own reading once that hears, and
// until then the recorder's clips, which are slower but heard where nothing else did.
export function levels_beside(
  stream: MediaStream,
  live: () => boolean,
  orphans = decode_orphans(),
) {
  const call = call_levels(stream, live)
  let clips: ReturnType<typeof recorder_levels> | null = recorder_levels(
    stream,
    live,
    recorder_samples,
    orphans,
  )
  let [over, level, heard] = [false, 0, false]
  return {
    tick: () => {
      if (over) return

      const said = call.next()

      if (said === null) {
        clips ??= recorder_levels(stream, live, recorder_samples, orphans)
        level = clips.next()
        heard = clips.heard()
        return
      }

      if (clips !== null) {
        clips.stop()
        clips = null
      }
      level = said
      heard = said * said > heard_floor
    },
    pause: () => {
      call.pause()
      clips?.pause()
      level = 0
      heard = false
    },
    level: () => level,
    heard: () => heard,
    stop: () => {
      over = true
      call.stop()
      clips?.stop()
      clips = null
    },
  }
}
