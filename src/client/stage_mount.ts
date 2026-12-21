// The stage owns a read-only camera. Following frames the whole board; navigating changes
// only this camera. In either mode the uploader renders all ink, independent of the viewport.

import { react, type Atom, type Editor, type TLEventInfo, type TLPageId } from 'tldraw'
import {
  fetch_wait_ms_max,
  image_edge_pixels_max,
  image_padding_px,
  image_scale_max,
  path_drawing_png,
  render_delay_ms,
} from '../shared/constants'
import { assert } from '../shared/assert'
import { blocks_reach } from './block_reach'
import { preview_put } from './preview_request'
import { board_query } from '../shared/board_session'
import { time_real } from '../shared/time'
import { drawing_uploader_create } from './drawing_uploader'
import {
  follow_idle_ms,
  follow_moves,
  follow_rest_ms,
  grown_past,
  zoom_fitting,
  type Box,
} from './stage_follow'
import { motion_curve, motion_ms } from './motion'
import { preview_turn } from './after_paint'
import { page_quiet_start } from './page_quiet'
import { shape_is_guest } from '../shared/multiplayer'
import { export_lane, preview_changes } from './export_lane'
import { preview_draw } from './preview_layers'
import { page_thumbs_for } from './page_thumbs'
import { preview_cache } from './stage_preview_cache'
import { render_start } from './stage_render'
import type { NativeViewChoice } from './native_view_choice'

type ConnectionWatch = { current: () => void }

// Total space kept clear around the drawing, across both sides of each axis.
const fit_inset_px = 160

// A small sketch is not blown up to fill a monitor: past this it only looks coarse.
const fit_zoom_max = 2

// A board written zoomed far out is far larger than a window. tldraw stops zooming out at a
// twentieth, which would crop such a board, so the stage's own floor is ten times lower.
const fit_zoom_min = 0.005
const zoom_steps = [fit_zoom_min, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8]

// The image is drawn once nobody has been at the Mac, nor drawn on the board, and the board has
// been open, this long: drawing a full board holds the page for frames at a time, which would be
// seen as a board opens or follows a phone to another, as someone pans, or as strokes come in.
const image_quiet_ms = 1000

// Someone who keeps panning holds it back no longer than this, so a fetch waiting on the image
// (`fetch_wait_ms_max`) still finds it. The drawing then takes turns with the page.
const image_quiet_wait_ms_max = 1500
assert(
  render_delay_ms + image_quiet_wait_ms_max < fetch_wait_ms_max,
  'an image held back for quiet is still drawn while a fetch waits for it',
)

export function stage_mount(
  editor: Editor,
  session: string,
  following: Atom<boolean>,
  views: NativeViewChoice,
  image_hash?: string,
  connection?: ConnectionWatch,
): () => void {
  editor.user.updateUserPreferences({ colorScheme: 'light' })
  editor.updateInstanceState({ isReadonly: true, isGridMode: true })
  editor.setCameraOptions({ wheelBehavior: 'pan', zoomSteps: zoom_steps })

  // Escape in the SDK's idle hand switches to select. The stage has no selection tool.
  const hand_stop = react('stage hand', () => {
    if (editor.getCurrentToolId() !== 'hand') editor.setCurrentTool('hand')
  })
  following.set(true)

  const page_stop = page_follow_start(editor, following)
  const navigation_stop = navigation_start(editor, following)
  const bounds_stop = container_watch(editor)
  const fit_stop = fit_start(editor, following)
  const upload_stop = upload_start(editor, session, views, image_hash, connection)
  const shots_stop = shots_start(editor, session)

  // A host may ask to see some shapes or one area: rendered here, as the image is.
  const render_stop = render_start(editor, session, views)
  return () => {
    hand_stop()
    page_stop()
    navigation_stop()
    bounds_stop()
    fit_stop()
    upload_stop()
    shots_stop()
    render_stop()
  }
}

// Each device turns its own page. While it follows, the stage shows the page being drawn on:
// the newest when it opens, then the page of each shape drawn or changed and each page made, so
// its picture of the drawing is of the page in hand. A page turned to by hand lets go of
// following, and following again goes back to the page last drawn on.
function page_follow_start(editor: Editor, following: Atom<boolean>): () => void {
  const newest = editor.getPages().at(-1)

  if (newest !== undefined && newest.id !== editor.getCurrentPageId()) {
    editor.setCurrentPage(newest.id)
  }

  let drawn = editor.getCurrentPageId()
  const show = () => {
    if (drawn !== editor.getCurrentPageId() && editor.getPage(drawn)) editor.setCurrentPage(drawn)
  }

  const listen_stop = editor.store.listen(
    ({ changes }) => {
      const added = Object.values(changes.added)
      const made = [...added, ...Object.values(changes.updated).map(([, to]) => to)]
      let page: TLPageId | null = null

      for (const record of made) {
        if (record.typeName === 'shape') page = editor.getAncestorPageId(record) ?? page
      }

      for (const record of added) {
        if (record.typeName === 'page') page = record.id
      }

      if (page === null) return

      drawn = page

      if (following.get()) show()
    },
    { scope: 'document' },
  )

  // Only a change from let go to following moves the page: the reaction also runs as the page
  // in front changes, and a page just turned to by hand is let go of after it has come.
  let mode = following.get() ? 'following' : 'detached'
  const react_stop = react('stage page follow', () => {
    const follows = following.get()
    const resumed = follows && mode === 'detached'
    mode = follows ? 'following' : 'detached'

    if (resumed) show()
  })
  return () => {
    listen_stop()
    react_stop()
  }
}

// Observe navigation at its source, not camera record changes: a fit is a camera change too.
function navigation_start(editor: Editor, following: Atom<boolean>) {
  const detach = () => {
    if (following.get() && editor.getCurrentPageShapeIds().size > 0) {
      following.set(false)
    }
  }

  // In 4.2.3 wheel, pinch and middle-button pan return before the SDK's post-event hook.
  const before = (event: TLEventInfo) => {
    if (event.type === 'wheel') {
      if (event.ctrlKey ? event.delta.z : event.delta.x || event.delta.y) detach()
    }

    if (event.name === 'pinch' && editor.inputs.isPinching) {
      const zoom = event.point.z ?? editor.getZoomLevel()

      if (event.delta.x || event.delta.y || zoom !== editor.getZoomLevel()) detach()
    }

    if (event.type === 'click' && event.phase === 'settle-up') detach()

    if (
      event.name === 'pointer_move' &&
      event.pointerId >= 0 &&
      editor.inputs.isPanning &&
      editor.inputs.isPointing
    ) {
      detach()
    }
  }

  // The hand tool has already passed its drag threshold. Ignore synthetic moves emitted by
  // the SDK during a camera update (negative pointer IDs), hover, and a simple press.
  const after = (event: TLEventInfo) => {
    if (event.name === 'pointer_move' && event.pointerId >= 0 && editor.isIn('hand.dragging')) {
      detach()
    }
  }

  editor.on('before-event', before)
  editor.on('event', after)
  return () => {
    editor.off('before-event', before)
    editor.off('event', after)
  }
}

// When someone was last at the Mac: a press, a key or a scroll anywhere on the page.
function touch_watch() {
  let touched_ms = -follow_idle_ms
  const touched = () => (touched_ms = performance.now())
  const names = ['pointerdown', 'keydown', 'wheel'] as const

  for (const name of names) window.addEventListener(name, touched, { capture: true, passive: true })

  const stop = () => {
    for (const name of names) window.removeEventListener(name, touched, { capture: true })
  }
  return { idle_in_ms: () => touched_ms + follow_idle_ms - performance.now(), stop }
}

// tldraw throttles its own ResizeObserver to 200ms; update screen bounds right away when the
// surface changes size (for example, chat opening beside the canvas under reduced motion),
// except while the chat edge is being dragged.
export function container_watch(editor: Editor): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {}

  const container = editor.getContainer()
  const board = container.closest<HTMLElement>('.board')
  const observer = new ResizeObserver(() => {
    if (board?.dataset.resizing !== undefined) return

    editor.updateViewportScreenBounds(container)
  })
  observer.observe(container)
  return () => observer.disconnect()
}

const fit_limits = { inset: fit_inset_px, min: fit_zoom_min, max: fit_zoom_max }

// Whether a following frame should move, now that the drawing has rested.
function frame_strays(editor: Editor): boolean {
  const bounds = editor.getCurrentPageBounds()

  if (bounds === undefined) return false

  const zoom_fit = zoom_fitting(bounds, editor.getViewportScreenBounds(), fit_limits)
  return follow_moves(bounds, editor.getViewportPageBounds(), editor.getZoomLevel(), zoom_fit)
}

// What the frame answers to: the drawing's bounds, the window it is shown in, and whether the
// chat has taken its room beside the drawing, which it does once it has come in.
function stage_seen(editor: Editor, board: HTMLElement | null) {
  const ink = editor.getCurrentPageBounds()
  const viewport = editor.getViewportScreenBounds()
  const ink_key = [ink?.x, ink?.y, ink?.w, ink?.h].join(' ')

  // Follow a resized window, not movements of the chat divider.
  const width = board?.clientWidth ?? viewport.w
  return { ink, ink_key, window: [width, viewport.h].join(' '), beside: viewport.w < width - 1 }
}

// While following, keep the whole drawing framed: at once for a board just opened or a window
// resized, gliding for a frame given back or the room the chat takes and gives back, and
// otherwise once the pen has rested, and only when the drawing has left the frame or shrunk
// well inside it. A frame someone moved is given back to following when the drawing grows past
// it and nobody has been at the Mac for a while.
function fit_start(editor: Editor, following: Atom<boolean>) {
  let fitted_for = { window: '', beside: false }
  let ink_seen = ''
  let released: Box | null = null

  // Whether the frame followed when last looked at, and whether a drawing was ever framed.
  let mode: 'opening' | 'following' | 'detached' = 'opening'
  let [fitted, frame, timer] = [false, 0, 0]
  const board = editor.getContainer().closest<HTMLElement>('.board')
  const touch = touch_watch()

  const fit = (moving: boolean): void => {
    const bounds = editor.getCurrentPageBounds()

    if (!following.get() || bounds === undefined) return

    fitted = true
    editor.updateViewportScreenBounds(editor.getContainer())
    const animation = moving ? { duration: motion_ms('open'), easing: motion_curve() } : undefined
    editor.zoomToBounds(bounds, { inset: fit_inset_px, targetZoom: fit_zoom_max, animation })
  }

  // The drawing has held still for the rest interval.
  const rested = (): void => {
    timer = 0
    const bounds = editor.getCurrentPageBounds()

    if (following.get()) return frame_strays(editor) ? fit(true) : undefined

    if (bounds === undefined || !grown_past(released, bounds, editor.getViewportPageBounds()))
      return

    const wait_ms = touch.idle_in_ms()

    if (wait_ms > 0) timer = window.setTimeout(rested, wait_ms)
    else following.set(true)
  }
  const fit_soon = (moving: boolean) => {
    window.clearTimeout(timer)
    window.cancelAnimationFrame(frame)
    frame = window.requestAnimationFrame(() => fit(moving))
  }

  const react_stop = react('stage fit', () => {
    const follows = following.get()
    const { ink, ink_key, ...seen } = stage_seen(editor, board)

    // A frame just let go remembers the drawing it was let go on.
    if (!follows && mode !== 'detached') released = ink ?? null

    if (follows && mode === 'detached') fit_soon(true)
    else if (follows && (!fitted || seen.window !== fitted_for.window)) fit_soon(false)
    else if (follows && seen.beside !== fitted_for.beside) fit_soon(true)
    else if (ink_key !== ink_seen) {
      window.clearTimeout(timer)
      timer = window.setTimeout(rested, follow_rest_ms)
    }

    if (follows) fitted_for = seen

    mode = follows ? 'following' : 'detached'
    ink_seen = ink_key
  })
  return () => {
    react_stop()
    touch.stop()
    window.cancelAnimationFrame(frame)
    window.clearTimeout(timer)
  }
}

// The image is of the drawing at rest, whichever view this Mac shows: it is identified by the
// records alone, so it never depends on a choice made on one screen.
function upload_start(
  editor: Editor,
  session: string,
  views: NativeViewChoice,
  image_hash?: string,
  connection?: ConnectionWatch,
): () => void {
  const quiet = page_quiet_start(image_quiet_ms, image_quiet_wait_ms_max)
  const gone = new AbortController()
  const uploader = drawing_uploader_create(
    {
      time: time_real,
      quiet: quiet.wait,
      records: () => {
        const types = editor.store.scopedTypes.document
        return editor.store.allRecords().filter((record) => types.has(record.typeName))
      },
      render: (signal) => canvas_image(editor, signal, views),

      // Called straight after the uploader has checked that the records still hash to `hash`,
      // so these bounds are the bounds of the drawing in the image.
      upload: async (hash, bytes) => {
        const bounds = views.at_rest(() => editor.getCurrentPageBounds())
        const bounds_query =
          bounds === undefined
            ? ''
            : `&bounds=${[bounds.x, bounds.y, bounds.w, bounds.h].map(rounded).join(',')}`
        const query = `document_hash=${hash}&${board_query(session)}${bounds_query}`
        const png = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' })
        preview_cache.remember(session, hash, png)
        return preview_put(`${path_drawing_png}?${query}`, png, gone.signal)
      },
    },
    image_hash,
  )

  // A stroke from another screen is drawn here as it comes, so it counts as a touch.
  const listen_stop = preview_changes(editor.store, () => {
    quiet.touch()
    uploader.change_notify()
  })

  // If uploads exhausted retries while the board was down, reconnecting retries the drawing.
  const previous = connection?.current
  if (connection !== undefined) connection.current = () => uploader.online_notify()

  // Let the fitted canvas paint before starting the first export's rest interval. On a dense
  // page layout can otherwise consume the entire interval before the first user input.
  let stop_turn = preview_turn(() => {
    stop_turn = preview_turn(() => uploader.change_notify())
  })
  return () => {
    stop_turn()
    listen_stop()
    if (connection !== undefined && previous !== undefined) connection.current = previous
    gone.abort()
    uploader.stop()
    quiet.stop()
  }
}

// The pictures of the pages wait for a longer quiet than the image of the drawing, which agents
// wait on, and come after it. Someone who never leaves the Mac alone holds them back no longer
// than this.
const shots_quiet_ms = 2500
const shots_quiet_wait_ms_max = 30_000

// The board keeps a picture of each page for every screen's list of pages, so a phone shows
// them without drawing each: the Mac draws those it lacks while nobody is at it.
function shots_start(editor: Editor, session: string): () => void {
  const quiet = page_quiet_start(shots_quiet_ms, shots_quiet_wait_ms_max)
  const listen_stop = editor.store.listen(() => quiet.touch(), { scope: 'document' })
  const keep_stop = page_thumbs_for(editor, session).board_keep(quiet.wait)
  return () => {
    keep_stop()
    listen_stop()
    quiet.stop()
  }
}

// Bounds to a thousandth of a page unit keep the query short.
function rounded(value: number): number {
  return Math.round(value * 1000) / 1000
}

// Everything on the canvas as one PNG, or null when there is nothing on it. When `views` is
// given, the view at rest is held synchronously once the export lane opens, so queued exports
// neither render in a local view nor keep the screen in rest mode while waiting.
export async function canvas_image(
  editor: Editor,
  signal?: AbortSignal,
  views?: NativeViewChoice,
): Promise<Uint8Array | null> {
  const image = await export_lane(
    () => {
      const draw = () => {
        const ids = editor
          .getCurrentPageShapes()
          .filter((shape) => !shape_is_guest(shape))
          .map((shape) => shape.id)
        const reach = blocks_reach(editor)
        const bounds = reach ?? editor.getCurrentPageBounds()

        if (ids.length === 0 || bounds === undefined) return Promise.resolve(null)

        // Sharp for a drawing of ordinary size, and capped so a sprawling one stays a sane file.
        const edge_px = Math.max(bounds.w, bounds.h) + image_padding_px * 2
        const pixel_ratio = Math.min(image_scale_max, image_edge_pixels_max / edge_px)
        const options = {
          format: 'png' as const,
          signal,
          background: true,
          padding: image_padding_px,
          pixelRatio: pixel_ratio,
          ...(reach && { bounds: reach }),
          ...(views && { atRest: <T>(run: () => T) => views.at_rest(run) }),
        }
        return preview_draw(editor, ids, options)
      }
      return views === undefined ? draw() : views.at_rest(draw)
    },
    editor,
    signal,
  )
  return image === null ? null : new Uint8Array(await image.blob.arrayBuffer())
}
