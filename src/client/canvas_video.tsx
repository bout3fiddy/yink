// A video on the canvas, one the board keeps (`shared/canvas_video.ts`). It shows a frame of
// itself, with a play mark while it is still, and never plays by itself: a board of videos
// playing would cost an iPad the memory its canvas needs. A touch on it opens the board's viewer
// over the canvas, playing inline with its sound and a Close button; closing it stops where it
// was, and the next touch goes on from there.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  HTMLContainer,
  useEditor,
  useValue,
  VideoShapeUtil,
  type Editor,
  type SvgExportContext,
  type TLShapeId,
  type TLVideoShape,
} from 'tldraw'
import { assert } from '../shared/assert'
import { path_canvas_video } from '../shared/canvas_video'
import { Button } from './button'
import { preview_turn } from './after_paint'
import { media_reads, video_still } from './video_still'
import { contacts_listen } from './contacts'
import { contact_free } from './script_drags'
import './chat_media.css'
import './canvas_video.css'

// The board's own address for a video the canvas shows, or null for any other record.
export function video_src_own(src: unknown): string | null {
  return typeof src === 'string' && src.startsWith(`${path_canvas_video}?`) ? src : null
}

export class BoardVideoShapeUtil extends VideoShapeUtil {
  // A touch plays it: there is nothing in it to edit.
  override canEdit() {
    return false
  }

  override component(shape: TLVideoShape) {
    return <BoardVideo shape={shape} />
  }

  // In a picture of the drawing, the frame it shows, no wider than the picture needs; or, if
  // that frame is slow to come, the play mark alone where it lies. A render waits a few seconds
  // in all, and a large video's first frame can take longer than that to arrive.
  override async toSvg(shape: TLVideoShape, ctx: SvgExportContext & { signal?: AbortSignal }) {
    const asset_id = shape.props.assetId
    const src = video_src_own(asset_id === null ? null : this.editor.getAsset(asset_id)?.props.src)
    const width = Math.ceil(shape.props.w * 2)
    const frame = src === null
      ? null
      : await video_frame(this.editor, src, shown_at(shape), width, ctx.signal)
    const { w, h } = shape.props
    const mark = mark_size(shape)
    const pill = { x: (w - mark * 1.5) / 2, y: (h - mark) / 2, width: mark * 1.5, height: mark }
    const play = `translate(${w / 2 - mark * 0.22} ${h / 2 - mark * 0.25}) scale(${mark / 48})`
    return (
      <g>
        <rect width={w} height={h} rx={12} fill="#26231e" />
        {frame !== null && <image href={frame} width={w} height={h} />}
        <rect {...pill} rx={mark / 2} fill="#2f5d46" />
        <path d="M7 4.5v15l12.5-7.5z" transform={play} fill="#fffefb" />
      </g>
    )
  }
}

// How long a picture of the drawing waits for a video's frame before it shows the mark alone.
const video_frame_wait_ms = 1500

// The frame at `at` seconds, as a JPEG at most `width` wide, or null if it is not there soon.
async function video_frame(
  editor: Editor,
  src: string,
  at: number,
  width: number,
  signal?: AbortSignal,
) {
  assert(width >= 1 && at >= 0, 'a frame is asked for at a time and a size')
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  const ready = video_still(
    media_reads.get(editor.store), video, src + '#t=' + at, signal, video_frame_wait_ms,
  )
  try {
    if (!(await ready) || video.videoWidth === 0) return null

    const scale = Math.min(1, width / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.85)
  } catch {
    return null
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

// The second a video shows while still: its first frame's, unless the shape names another, as
// a video that opens on blank paper might.
function shown_at(shape: TLVideoShape): number {
  const time = shape.props.time
  return Number.isFinite(time) && time > 0 ? time : 0.001
}

const mark_size = (shape: TLVideoShape) =>
  Math.max(24, Math.min(shape.props.w, shape.props.h) * 0.16)

// iPadOS standalone PWAs and some Safari builds bypass the service worker for AVPlayer media
// requests, leaving <video src="/api/video?..."> unloaded over home/direct roads. Falling back to
// window.fetch() -> Blob URL on tap rides the page's open road directly and gives AVPlayer a
// local object URL it can decode inside the viewer.
const video_blob_cache_max = 4
const video_blobs = new Map<string, string>()
const video_blobs_loading = new Map<string, Promise<string | null>>()
const video_open_event = 'board-video-open'

function video_blob_load(src: string): Promise<string | null> {
  assert(src.startsWith(`${path_canvas_video}?`), 'only board videos are fetched into blobs')
  const cached = video_blobs.get(src)
  if (cached !== undefined) {
    video_blobs.delete(src)
    video_blobs.set(src, cached)
    return Promise.resolve(cached)
  }
  const inflight = video_blobs_loading.get(src)
  if (inflight !== undefined) return inflight

  const loaded = window
    .fetch(src)
    .then(async (response) => {
      if (!response.ok) return null
      const blob = await response.blob()
      if (blob.size === 0) return null
      const url = URL.createObjectURL(blob)
      while (video_blobs.size >= video_blob_cache_max) {
        const oldest = video_blobs.keys().next().value
        if (oldest === undefined) break
        const old_url = video_blobs.get(oldest)
        video_blobs.delete(oldest)
        if (old_url !== undefined) URL.revokeObjectURL(old_url)
      }
      video_blobs.set(src, url)
      return url
    })
    .catch(() => null)
    .finally(() => {
      video_blobs_loading.delete(src)
    })

  video_blobs_loading.set(src, loaded)
  return loaded
}

type Playback = {
  source: string | null
  phase: 'inline' | 'recovering' | 'open'
  blob_url: string | null
}

function inline_video(source: string | null): Playback {
  const blob_url = source === null ? null : video_blobs.get(source) ?? null
  return { source, phase: 'inline', blob_url }
}

function use_video_open(
  src: string | null,
  film_ref: React.RefObject<HTMLVideoElement | null>,
) {
  const [playback, change] = useState(() => inline_video(src))
  useEffect(() => {
    change((prior) => prior.source === src ? prior : inline_video(src))
  }, [src])

  useEffect(() => {
    const film = film_ref.current
    if (film === null || src === null) return

    let active = true
    const on_open = () => {
      const unloaded =
        film.dataset.blobSrc !== 'yes' && (film.error !== null || film.readyState === 0)
      if (!unloaded) {
        // Mount the modal synchronously inside the tap gesture so Safari allows unmuted play().
        flushSync(() => change((prior) => ({ ...prior, phase: 'open' })))
        return
      }
      change((prior) => ({ ...prior, phase: 'recovering' }))
      void video_blob_load(src).then((url) => {
        if (!active) return
        change((prior) => {
          if (prior.source !== src || prior.phase !== 'recovering') return prior
          return url === null ? inline_video(src) : { source: src, phase: 'open', blob_url: url }
        })
      })
    }

    film.addEventListener(video_open_event, on_open)
    return () => {
      active = false
      film.removeEventListener(video_open_event, on_open)
    }
  }, [src, film_ref])

  const close = useCallback(() => change((prior) => ({ ...prior, phase: 'inline' })), [])
  const { phase, blob_url } = playback.source === src ? playback : inline_video(src)
  return { blob_url, loading: phase === 'recovering', open: phase === 'open', close }
}

function PlayMark({ mark, loading }: { mark: number; loading: boolean }) {
  return (
    <span
      className={`board-video__play${loading ? ' board-video__play--loading' : ''}`}
      style={{ width: mark * 1.5, height: mark }}
      aria-hidden="true"
    >
      {loading ? (
        <span
          className="board-video__spinner"
          style={{ width: mark * 0.45, height: mark * 0.45 }}
        />
      ) : (
        <svg viewBox="0 0 24 24" style={{ width: mark * 0.5, height: mark * 0.5 }}>
          <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" />
        </svg>
      )}
    </span>
  )
}

// Mount the tap target immediately. Let the drawing paint before starting
// native video I/O, even on a stage just following another device.
function use_still(
  editor: Editor,
  ref: React.RefObject<HTMLVideoElement | null>,
  src: string | null,
) {
  useLayoutEffect(() => {
    const film = ref.current
    if (!film || !src) return
    // A cached movie is local. Install it in the same commit as its play target.
    if (src.startsWith('blob:')) {
      film.src = src
      return () => film.removeAttribute('src')
    }
    const gone = new AbortController()
    const reads = media_reads.get(editor.store)
    const cancel = preview_turn(() => {
      void video_still(reads, film, src, gone.signal, 20_000)
    })
    return () => {
      cancel()
      gone.abort()
      if (film.hasAttribute('src')) {
        film.removeAttribute('src')
        film.load()
      }
    }
  }, [editor, ref, src])
}

function BoardVideo({ shape }: { shape: TLVideoShape }) {
  const editor = useEditor()
  const asset_id = shape.props.assetId
  const src = useValue(
    'board video',
    () => video_src_own(asset_id === null ? null : editor.getAsset(asset_id)?.props.src),
    [editor, asset_id],
  )
  const film_ref = useRef<HTMLVideoElement | null>(null)
  const resume_ref = useRef(0)
  const { blob_url, loading, open, close } = use_video_open(src, film_ref)
  const effective_src = blob_url ?? src
  const still = effective_src === null ? null : effective_src + '#t=' + shown_at(shape)
  use_still(editor, film_ref, still)
  const label = shape.props.altText || 'Video'

  useEffect(() => {
    resume_ref.current = 0
  }, [src])

  // The frame it shows while still is asked for by its time at the end of its address: Safari
  // shows none of a video it has only the length of.
  return (
    <HTMLContainer id={shape.id} className="board-video">
      {effective_src !== null && (
        <video
          ref={film_ref}
          className="board-video__film"
          data-board-video={shape.id}
          data-blob-src={blob_url !== null ? 'yes' : undefined}
          preload="metadata"
          muted
          playsInline
          draggable={false}
          aria-label={label}
        />
      )}
      <PlayMark mark={mark_size(shape)} loading={loading} />
      {open && effective_src !== null && (
        <CanvasVideoViewer
          src={effective_src}
          label={label}
          start_at={resume_ref.current}
          on_time={(time) => {
            resume_ref.current = time
          }}
          on_close={close}
        />
      )}
    </HTMLContainer>
  )
}

type Fullscreen = HTMLVideoElement & {
  webkitExitFullscreen?: () => void
  webkitDisplayingFullscreen?: boolean
}

function exit_fullscreen(film: Fullscreen | null) {
  if (film === null) return
  if (document.fullscreenElement === film) {
    void document.exitFullscreen().catch(() => {})
  } else if (film.webkitDisplayingFullscreen) {
    film.webkitExitFullscreen?.()
  }
}

type ViewerProps = {
  src: string
  label: string
  start_at: number
  on_time: (seconds: number) => void
  on_close: () => void
}

function player_seek(player: HTMLVideoElement, seconds: number) {
  if (seconds <= 0) return
  try {
    player.currentTime = seconds
  } catch {}
}

// A portal moves the dialog out of the canvas in the DOM. React still passes its events to
// the canvas. Mark them as the player's so tldraw cannot capture a scrub or cancel the
// touchend that turns into a click on Close or beside the film.
function use_player_events() {
  const handled = useEditor().markEventAsHandled
  return {
    onPointerDown: handled,
    onPointerMove: handled,
    onPointerUp: handled,
    onPointerCancel: handled,
    onTouchStart: handled,
    onTouchEnd: handled,
  }
}

// Plays the board's video inline inside a modal dialog over everything (matching `chat_media.tsx`),
// avoiding native `webkitEnterFullscreen` traps on iOS/iPadOS PWAs and always offering Close.
function CanvasVideoViewer({ src, label, start_at, on_time, on_close }: ViewerProps) {
  const events = use_player_events()
  const dialog_ref = useRef<HTMLDialogElement>(null)
  const player_ref = useRef<Fullscreen>(null)
  const phase = useRef<'opening' | 'mounted' | 'closing' | 'detached'>('opening')

  const finish = useCallback(() => {
    if (phase.current !== 'mounted') return
    phase.current = 'closing'
    const player = player_ref.current
    if (player !== null) {
      on_time(player.ended || !Number.isFinite(player.currentTime) ? 0 : player.currentTime)
      exit_fullscreen(player)
      player.pause()
    }
    on_close()
  }, [on_time, on_close])

  useLayoutEffect(() => {
    const dialog = dialog_ref.current
    const player = player_ref.current
    assert(dialog !== null && player !== null, 'the video viewer is mounted')
    phase.current = 'mounted'
    dialog.showModal()
    const seek = () => player_seek(player, start_at)
    if (player.readyState >= 1) seek()
    else player.addEventListener('loadedmetadata', seek, { once: true })
    void player.play().catch(() => {})
    return () => {
      phase.current = 'detached'
      player.removeEventListener('loadedmetadata', seek)
      exit_fullscreen(player)
      player.pause()
      if (dialog.open) dialog.close()
    }
  }, [start_at])

  const beside = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as Element).closest('video, button')) finish()
  }
  const keys = (event: KeyboardEvent<HTMLDialogElement>) => event.stopPropagation()
  return createPortal(
    <dialog
      ref={dialog_ref}
      className="viewer"
      aria-label={label}
      onClose={finish}
      onCancel={(event) => {
        event.preventDefault()
        finish()
      }}
      {...events}
      onClick={beside}
      onKeyDown={keys}
    >
      <div className="viewer__page">
        <video
          ref={player_ref}
          src={src}
          controls
          playsInline
          aria-label={label}
          onEnded={finish}
        />
      </div>
      <Button kind="close" className="viewer__close" aria-label="Close" onClick={finish} />
    </dialog>,
    document.body,
  )
}

// A tap that no tool takes, on a video, opens its viewer: the Mac's hand, a finger while the
// Pencil holds the tools, or a finger holding nothing where it is the pen (`script_drags.ts`).
export function video_taps_install(editor: Editor): () => void {
  let candidate: number | null = null
  return contacts_listen({
    began: (contact) => {
      candidate = contact_free(editor, contact) ? contact.serial : null
    },
    ended: ({ contact, tap, x, y }) => {
      if (contact.serial !== candidate) return

      candidate = null
      const film = tap ? video_at(editor, { x, y }) : null

      if (film !== null) film.dispatchEvent(new CustomEvent(video_open_event))
    },
  })
}

// The video of the shape shown at this point on the screen, when it is a video.
function video_at(editor: Editor, screen: { x: number; y: number }): HTMLVideoElement | null {
  const shape = editor.getShapeAtPoint(editor.screenToPage(screen), { hitInside: true })

  if (shape?.type !== 'video' || editor.isShapeHidden(shape)) return null

  const id = shape.id as TLShapeId
  const selector = `video[data-board-video="${CSS.escape(id)}"]`
  const film = editor.getContainer().querySelector(selector)
  return film instanceof HTMLVideoElement ? film : null
}
