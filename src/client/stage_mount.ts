import type { Editor } from 'tldraw'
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

const image_quiet_ms = 1000

const image_quiet_wait_ms_max = 1500
assert(
  render_delay_ms + image_quiet_wait_ms_max < fetch_wait_ms_max,
  'an image held back for quiet is still drawn while a fetch waits for it',
)

export function exports_start(
  editor: Editor,
  session: string,
  views: NativeViewChoice,
  image_hash: string | undefined,
  connection: ConnectionWatch,
): () => void {
  const bounds_stop = container_watch(editor)
  const upload_stop = upload_start(editor, session, views, image_hash, connection)
  const shots_stop = shots_start(editor, session)
  const render_stop = render_start(editor, session, views)
  return () => {
    bounds_stop()
    upload_stop()
    shots_stop()
    render_stop()
  }
}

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

  const listen_stop = preview_changes(editor.store, () => {
    quiet.touch()
    uploader.change_notify()
  })

  const previous = connection?.current
  if (connection !== undefined) connection.current = () => uploader.online_notify()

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

const shots_quiet_ms = 2500
const shots_quiet_wait_ms_max = 30_000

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

function rounded(value: number): number {
  return Math.round(value * 1000) / 1000
}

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
