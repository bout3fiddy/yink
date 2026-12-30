import { useCallback, useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { preview_valid } from '../shared/chat_crop'
import {
  video_bytes_max,
  video_kept_valid,
  video_route,
  video_seconds_valid,
  type VideoKept,
  type VideoRef,
} from '../shared/chat_video'
import { generation_header } from '../shared/generation'
import { whiteboard_path } from '../shared/whiteboard'
import { page_generation } from './page_generation'
import { road_send } from './roads'
import { thumb_edge_max } from './picture_thumbs'
import type { KeptFilm, KeptPicture } from './media_kept'

export type Arriving = {
  readonly file: File
  readonly state: 'arriving' | 'failed'

  readonly progress: number
  readonly frame: string | null
  readonly message: string
}

export class FilmError extends Error {}

const stall_ms_max = 30_000

const look_ms_max = 8_000
const frame_at_seconds = 0.1

const poster_edge_max = 720
const poster_quality = 0.85

const films_max = 4

const megabytes = video_bytes_max / (1024 * 1024)

export function video_among(files: FileList | null | undefined): File | null {
  for (const file of Array.from(files ?? [])) {
    if (file.type.startsWith('video/')) return file
  }

  return null
}

export function video_send(session: string, file: File, progress: (part: number) => void) {
  assert(file.type.startsWith('video/'), 'only a video is sent here')
  let stall = 0
  let sending: { abort: () => void } | null = null
  const watch = () => {
    window.clearTimeout(stall)
    stall = window.setTimeout(() => sending?.abort(), stall_ms_max)
  }
  const done = new Promise<VideoKept>((resolve, reject) => {
    if (file.size === 0) return reject(new FilmError('This video is empty. Choose another.'))

    if (file.size > video_bytes_max) {
      return reject(new FilmError(`This video is over ${megabytes} MB. Choose a shorter one.`))
    }

    const headers: Record<string, string> = { 'content-type': file.type }
    if (page_generation) headers[generation_header] = page_generation

    const path = `${whiteboard_path}${video_route}?${board_query(session)}`
    const sent = road_send(path, headers, file, (part) => {
      watch()
      progress(part)
    })
    sending = sent
    watch()
    sent.done.then(
      (answer) => {
        window.clearTimeout(stall)
        const kept = film_answer(answer.status, answer.body, file)
        return kept instanceof FilmError ? reject(kept) : resolve(kept)
      },
      () => {
        window.clearTimeout(stall)
        reject(new FilmError('The video did not reach the computer. Send it again.'))
      },
    )
  })
  return { done, abort: () => sending?.abort() }
}

function film_answer(status: number, body: unknown, file: File): VideoKept | FilmError {
  const answer = (body ?? {}) as { code?: unknown; message?: unknown; video?: unknown }

  const kept = answer.video

  if (status === 200 && answer.code === 'video_kept' && video_kept_valid(kept)) {
    if (kept.bytes === file.size) return { type: kept.type, bytes: kept.bytes, sha256: kept.sha256 }
  }

  const told = (status >= 400 && status < 500) || status === 507

  if (told && typeof answer.message === 'string') return new FilmError(answer.message)

  return new FilmError('The computer did not keep the video. Send it again.')
}

type Look = { frame: string | null; poster: KeptPicture | null; seconds?: number }

export async function video_look(file: File): Promise<Look> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'

  let seconds: number | undefined

  try {
    await video_event(video, 'loadedmetadata', () => {
      video.src = url
      video.load()
    })
    const tenths = Math.round(video.duration * 10) / 10
    seconds = video_seconds_valid(tenths) ? tenths : undefined
    const at = Math.min(frame_at_seconds, video.duration / 2)
    if (!(await frame_ready(video, at))) {
      await video_event(video, 'seeked', () => { video.currentTime = at })
    }
    const pictures = await pictures_draw(video)
    return { ...pictures, ...(seconds !== undefined && { seconds }) }
  } catch {
    return { frame: null, poster: null, ...(seconds !== undefined && { seconds }) }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

function frame_ready(video: HTMLVideoElement, at: number): Promise<boolean> {
  if (typeof video.requestVideoFrameCallback !== 'function') return Promise.resolve(false)

  return new Promise((resolve) => {
    let done = false
    const finish = (ready: boolean) => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      video.cancelVideoFrameCallback(frame)
      video.removeEventListener('ended', stopped)
      video.removeEventListener('error', stopped)
      video.pause()
      resolve(ready)
    }
    const stopped = () => finish(false)
    const shown: VideoFrameRequestCallback = (_, info) => {
      if (done) return
      if (info.mediaTime >= at) finish(true)
      else frame = video.requestVideoFrameCallback(shown)
    }
    const timer = window.setTimeout(stopped, look_ms_max)
    let frame = video.requestVideoFrameCallback(shown)
    video.addEventListener('ended', stopped)
    video.addEventListener('error', stopped)
    void video.play().catch(stopped)
  })
}

function video_event(video: HTMLVideoElement, name: string, start: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(Error('too slow')), look_ms_max)
    const finish = (error?: Error) => {
      window.clearTimeout(timer)
      video.removeEventListener(name, ok)
      video.removeEventListener('error', failed)
      return error ? reject(error) : resolve()
    }
    const ok = () => finish()
    const failed = () => finish(Error('cannot play'))
    video.addEventListener(name, ok)
    video.addEventListener('error', failed)
    start()
  })
}

const pictures_source = `onmessage = async ({ data }) => {
  const { frame, width, height, poster, thumb, quality } = data
  const draw = async (edge, type) => {
    const scale = Math.min(1, edge / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const canvas = new OffscreenCanvas(w, h)
    canvas.getContext('2d').drawImage(frame, 0, 0, w, h)
    const blob = await canvas.convertToBlob({ type, quality })
    return { blob, width: w, height: h }
  }
  try {
    const large = await draw(poster, 'image/jpeg')
    const small = await draw(thumb, 'image/png')
    const url = new FileReaderSync().readAsDataURL(small.blob)
    postMessage({ poster: large, frame: url })
  } catch {
    postMessage(null)
  } finally {
    frame.close()
  }
}`

async function pictures_draw(video: HTMLVideoElement): Promise<Look> {
  if (typeof VideoFrame === 'function' && typeof OffscreenCanvas === 'function') {
    const pictures = await worker_pictures(video).catch(() => null)
    if (pictures && preview_valid(pictures.frame)) return pictures
  }
  const poster = await poster_draw(video)
  return { frame: frame_draw(video), poster }
}

async function worker_pictures(video: HTMLVideoElement): Promise<Look | null> {
  const source = new Blob([pictures_source], { type: 'text/javascript' })
  const url = URL.createObjectURL(source)
  let worker: Worker | undefined
  let timer = 0
  try {
    const painter = new Worker(url)
    worker = painter
    const frame = new VideoFrame(video)
    const size = { width: video.videoWidth, height: video.videoHeight }
    const options = { poster: poster_edge_max, thumb: thumb_edge_max, quality: poster_quality }
    return await new Promise<Look | null>((resolve) => {
      painter.onmessage = ({ data }) => resolve(data)
      painter.onerror = painter.onmessageerror = () => resolve(null)
      timer = window.setTimeout(() => resolve(null), look_ms_max)
      try {
        painter.postMessage({ frame, ...size, ...options }, [frame])
      } finally {
        frame.close()
      }
    })
  } finally {
    window.clearTimeout(timer)
    worker?.terminate()
    URL.revokeObjectURL(url)
  }
}

function frame_draw(video: HTMLVideoElement): string | null {
  const { videoWidth: width, videoHeight: height } = video

  if (width === 0 || height === 0) return null

  const scale = Math.min(1, thumb_edge_max / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')

  if (context === null) return null

  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const url = canvas.toDataURL('image/png')
  canvas.width = 0
  canvas.height = 0
  return preview_valid(url) ? url : null
}

async function poster_draw(video: HTMLVideoElement): Promise<KeptPicture | null> {
  const { videoWidth: width, videoHeight: height } = video

  if (width === 0 || height === 0) return null

  const scale = Math.min(1, poster_edge_max / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')

  if (context === null) return null

  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', poster_quality),
  )
  const drawn = { width: canvas.width, height: canvas.height }
  canvas.width = 0
  canvas.height = 0
  return blob === null ? null : { blob, ...drawn }
}

const memory_key = (session: string, chat: string | undefined, sha256: string) =>
  `${session}\n${chat ?? ''}\n${sha256}`

function film_remembered<T>(
  session: string,
  chat: string | undefined,
  films: Map<string, T>,
  sha256: string,
  film: T,
) {
  films.set(memory_key(session, chat, sha256), film)
  const prefix = `${session}\n${chat ?? ''}\n`
  const held = [...films.keys()].filter((key) => key.startsWith(prefix))

  for (const old of held.slice(0, -films_max)) films.delete(old)
}

const frames = new Map<string, string>()
const films = new Map<string, KeptFilm>()

function memory_get<T>(
  map: Map<string, T>,
  session: string,
  chat: string | undefined,
  sha256: string,
): T | undefined {
  const own = map.get(memory_key(session, chat, sha256))
  if (own !== undefined) return own
  const tail = `\n${sha256}`
  for (const [key, value] of map) {
    if (key.startsWith(`${session}\n`) && key.endsWith(tail)) return value
  }
  return undefined
}

type Flight = {
  chat: string | undefined
  arriving: Arriving
  readonly look: Promise<Look>
  readonly abort: () => void
}

const flights = new Map<string, Flight>()
const flights_watching = new Set<() => void>()
const flight_key = (session: string, chat: string | undefined) => `${session}\n${chat ?? ''}`

function flights_changed() {
  for (const watch of flights_watching) watch()
}

function flights_watch(watch: () => void) {
  flights_watching.add(watch)
  return () => void flights_watching.delete(watch)
}

function flight_drop(key: string) {
  const flight = flights.get(key)

  if (flight === undefined) return

  flights.delete(key)
  flight.abort()
  flights_changed()
}

function flight_key_of(flight: Flight): string | null {
  for (const [key, one] of flights) if (one === flight) return key

  return null
}

export type FilmLanded = (session: string, chat: string | undefined, video: VideoRef) => void

function flight_start(session: string, chat: string | undefined, file: File, landed: FilmLanded) {
  const key = flight_key(session, chat)
  const previous = flights.get(key)
  flight_drop(key)
  const send = video_send(session, file, (progress) => {
    if (flight_key_of(flight) === null || flight.arriving.state !== 'arriving') return

    flight.arriving = { ...flight.arriving, progress }
    flights_changed()
  })
  const retry = previous?.arriving.file === file ? previous : null
  const look = retry?.look ?? video_look(file)
  const frame = retry?.arriving.frame ?? null
  const arriving: Arriving = { file, state: 'arriving', progress: 0, frame, message: '' }
  const flight: Flight = { chat, arriving, look, abort: send.abort }
  flights.set(key, flight)

  const prefix = `${session}\n${chat ?? ''}\n`
  const held = [...flights.keys()].filter((key) => key.startsWith(prefix))

  for (const old of held.slice(0, -films_max)) flight_drop(old)

  flights_changed()
  void look.then(({ frame }) => {
    if (flight_key_of(flight) === null) return

    flight.arriving = { ...flight.arriving, frame }
    flights_changed()
  })
  Promise.all([send.done, look]).then(
    ([kept, { frame, poster, seconds }]) => {
      const held = flight_key_of(flight)

      if (held === null) return

      flights.delete(held)
      flights_changed()

      if (frame !== null) film_remembered(session, flight.chat, frames, kept.sha256, frame)

      film_remembered(session, flight.chat, films, kept.sha256, { blob: file, poster })
      const video = { session, ...kept, ...(seconds !== undefined && { seconds }) }
      landed(session, flight.chat, video)
    },
    (error: unknown) => {
      if (flight_key_of(flight) === null) return

      const message = error instanceof FilmError ? error.message : 'The video did not arrive.'
      flight.arriving = { ...flight.arriving, state: 'failed', message }
      flights_changed()
    },
  )
}

export function film_carried(session: string, to: string) {
  const flight = flights.get(flight_key(session, undefined))

  if (flight === undefined) return

  flights.delete(flight_key(session, undefined))
  flight_drop(flight_key(session, to))
  flight.chat = to
  flights.set(flight_key(session, to), flight)
  flights_changed()
}

export function use_film(
  session: string,
  chat: string | undefined,
  choosable: () => boolean,
  video_set: (video: VideoRef | undefined) => void,
  landed: FilmLanded,
) {
  const key = flight_key(session, chat)
  const arriving = useSyncExternalStore(flights_watch, () => flights.get(key)?.arriving ?? null)
  const drop = useCallback(() => flight_drop(key), [key])
  const choose = (file: File) => {
    if (!choosable()) return

    video_set(undefined)
    flight_start(session, chat, file, landed)
  }
  const retry = () => {
    if (arriving?.state !== 'failed' || !choosable()) return

    flight_start(session, chat, arriving.file, landed)
  }
  const remove = () => {
    drop()
    video_set(undefined)
  }
  const frame_of = (sha256: string) => memory_get(frames, session, chat, sha256)
  const film_of = (sha256: string) => memory_get(films, session, chat, sha256) ?? null
  return { arriving, choose, retry, remove, drop, frame_of, film_of }
}

export type Film = ReturnType<typeof use_film>

export function film_at(session: string, chat: string | undefined) {
  return {
    arriving: flights.get(flight_key(session, chat))?.arriving ?? null,
    frame_of: (sha256: string) => memory_get(frames, session, chat, sha256),
    film_of: (sha256: string) => memory_get(films, session, chat, sha256) ?? null,
  }
}

export function film_length(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds))
  const minutes = Math.floor(whole / 60)
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`
}
