// The live connection to the board on the Mac.

import { getAssetUrlsByImport } from '@tldraw/assets/imports.vite'
import { useSync } from '@tldraw/sync'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  atom,
  uniqueId,
  useTLSchemaFromUtils,
  CollaboratorBrushOverlayUtil,
  CollaboratorHintOverlayUtil,
  CollaboratorScribbleOverlayUtil,
  CollaboratorShapeIndicatorOverlayUtil,
  tlenv,
  type TLAssetStore,
  type TLComponents,
  type TLRecord,
  type TLStore,
  type TLUser,
} from 'tldraw'
import { loadings, type BoardLoading } from './board_loading'
export { board_loading } from './board_loading'
import * as sync_core from '@tldraw/sync-core'
import { FpsScheduler } from '@tldraw/utils'
import type { TLPersistentClientSocket } from '@tldraw/sync-core'
import { after_paint } from './after_paint'
import { reconnect_watch } from './reconnect_watch'
import { render_heard } from './stage_render'
import { SyncJoin } from './sync_join'
import { StagedSocket } from './staged_socket'
import { gzip_adapter, gzip_asked, gzip_wanted, quiet_close_adapter } from './gzip_socket'
import { page_id_pattern } from '../shared/take'
import { prepare_page } from './first_page'
import { kept_page } from './board_pages'
import { page_generation } from './page_generation'
import {
  strokes_dismiss, strokes_hold, strokes_restore, strokes_return, strokes_take_kept,
  strokes_write, type Pending,
} from './page_hold'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { path_sync, type Role } from '../shared/constants'
import { path_picture, picture_src_drawn } from '../shared/board_picture'
import { canvas_reads, type PictureReads } from './picture_reads'
import { media_reads } from './video_still'
import { video_src_own } from './canvas_video'
import { road_socket, road_turned } from './roads'

// The sync library's own connection. It is exported, though left out of the published types.
// Each socket it opens is read through a GzipSocket, which inflates what the board gzipped.
type Socket = TLPersistentClientSocket<object, object> & {
  _setNewSocket(ws: WebSocket): void
  _reconnectManager: {
    lastAttemptStart: number | null
    disconnected(): void
    maybeReconnected(): void
  }
}
type Adapter = new (uri: () => Promise<string>) => Socket
const gzip = gzip_wanted()
const sdk = sync_core as unknown as {
  ClientWebSocketAdapter: Adapter
  getTlsyncProtocolVersion?: () => number
}
class ClockAdapter extends sdk.ClientWebSocketAdapter {
  constructor(uri: () => Promise<string>) {
    super(uri)
    const reconnect = this._reconnectManager
    const disconnected = reconnect.disconnected.bind(reconnect)
    reconnect.disconnected = () => {
      if ((reconnect.lastAttemptStart ?? 0) > Date.now()) reconnect.lastAttemptStart = null
      disconnected()
    }
    const maybeReconnected = reconnect.maybeReconnected.bind(reconnect)
    reconnect.maybeReconnected = () => {
      if ((reconnect.lastAttemptStart ?? 0) > Date.now()) reconnect.lastAttemptStart = Date.now()
      maybeReconnected()
    }
  }
}
const ClientWebSocketAdapter = gzip_adapter(quiet_close_adapter(ClockAdapter), gzip)

type Scheduler = {
  lastFlushTime: number
  targetTimePerFrame: number
  tick: (isOnNextFrame?: boolean) => void
}
const scheduler = FpsScheduler.prototype as unknown as Scheduler
const scheduler_tick = scheduler.tick
scheduler.tick = function (this: Scheduler, isOnNextFrame?: boolean) {
  const now = Date.now()
  if (now < this.lastFlushTime) this.lastFlushTime = now - this.targetTimePerFrame
  scheduler_tick.call(this, isOnNextFrame)
}

// Fonts and icons are served by the Mac, so the board works with no internet connection.
export const asset_urls = getAssetUrlsByImport()

// Every editor keeps its own cursor.
export const components_quiet: TLComponents = { CollaboratorCursor: null }

// The rest of another person's presence is drawn by the canvas's overlays. Each of these takes
// the place of the one it is named for and draws nothing.
const never = { isActive: () => false, getOverlays: () => [] }

class BrushQuiet extends CollaboratorBrushOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

class ScribbleQuiet extends CollaboratorScribbleOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

class HintQuiet extends CollaboratorHintOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

class IndicatorQuiet extends CollaboratorShapeIndicatorOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

export const overlays_quiet = [BrushQuiet, ScribbleQuiet, HintQuiet, IndicatorQuiet]

// A picture is kept by the board before the canvas names it (see canvas_pictures.ts), so the
// canvas library is never asked to store one. An asset is shown only from the board's own
// address for pictures, or for videos (`canvas_video.tsx`): a record that names any other
// place shows nothing.
//
// A picture is fetched no wider than it is drawn, in the screen's own pixels: the canvas says
// how large it is drawn, and asks again when the zoom settles. Whole, a board of screenshots
// cost an iPad hundreds of megabytes, and its canvas went blank. An export asks for the
// picture itself.
function use_assets(reads: PictureReads<string>): TLAssetStore {
  return useMemo<TLAssetStore>(
    () => ({
      upload: async () => {
        throw new Error('Images cannot be added to this board.')
      },
      resolve: (asset, context) => {
        const src = asset.props.src
        const width = 'w' in asset.props ? asset.props.w : 0

        // A video is fetched whole, in the parts its player asks for.
        if (asset.type === 'video') return video_src_own(src)

        if (typeof src !== 'string' || !src.startsWith(`${path_picture}?`)) return null

        if (context.shouldResolveToOriginal || !(Number.isInteger(width) && width >= 1)) {
          return reads.read(src)
        }

        return reads.read(picture_src_drawn(src, width, width * context.screenScale * context.dpr))
      },
    }),
    [reads],
  )
}

function use_canvas_media(session: string) {
  const reads = useMemo(
    () => canvas_reads(window.location.protocol, tlenv.isSafari),
    [session],
  )
  useEffect(() => reads.mount(), [reads])
  return { reads, asset_store: use_assets(reads) }
}

// A guest has no page picker. Only the owner's draw screen restores a saved page.
function first_address(
  address: URL, screen: 'draw' | 'guest', session: string, whole: boolean,
) {
  const first = new URL(address)
  if (whole) return first
  first.searchParams.set('parts', '1')
  if (screen === 'draw') {
    const kept = kept_page(() => window.localStorage, session)
    first.searchParams.set('front', kept && page_id_pattern.test(kept) ? kept : 'newest')
  }
  return first
}

// Only the computer running the board should spend time exporting pictures.
// No network device or guest is asked to do it.
export const local_editor = typeof window !== 'undefined' &&
  ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) &&
  !window.matchMedia('(pointer: coarse)').matches

function board_uri(role: Role, session: string, renders: boolean) {
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const url = new URL(path_sync, `${protocol}://${window.location.host}`)
  url.search = `role=${role}&${board_query(session)}`
  if (renders) url.searchParams.set('render', '1')
  if (page_generation) url.searchParams.set('generation', page_generation)
  return gzip_asked(url, gzip).href
}

// One board session's room. The sync library adds its own `sessionId` for this connection.
type Saved = {
  key: string; name: string; pending: Pending | null; text: string | null; primed: boolean
  applied: boolean
}
type SaveRef = { current: Saved | null }

function take_saved(held: SaveRef, screen: 'draw' | 'guest', session: string): Saved {
  const key = screen === 'draw' ? session : `guest:${session}`
  const prior = held.current
  if (prior?.key === key) return prior
  if (prior !== null && prior.pending !== null && !prior.applied) {
    strokes_return(prior.key, prior.pending)
  }
  const taken = strokes_take_kept(key)
  const saved = {
    key, name: `strokes.${key}`, pending: taken.pending, text: taken.text, primed: false,
    applied: false,
  }
  held.current = saved
  return saved
}

function restore_saved(socket: TLPersistentClientSocket<object, object>, saved: Saved): void {
  if (saved.pending?.store === undefined) return
  const stop = socket.onReceiveMessage((message) => {
    if ((message as { type?: unknown }).type !== 'connect') return
    const restored = strokes_restore(saved.pending!)
    if (restored === null) return
    stop()
    saved.primed = restored
  })
}

function push_stream<T extends object>(socket: T, stream: string | undefined, saved: Saved): T {
  if (stream !== undefined) {
    Object.defineProperty(socket, 'pushStoreId', { configurable: true, value: stream })
    restore_saved(socket as TLPersistentClientSocket<object, object>, saved)
  }
  return socket
}

function use_connect(
  uri: string, renders: boolean, loading: BoardLoading, saved: SaveRef,
  screen: 'draw' | 'guest', session: string, schema: ReturnType<typeof useTLSchemaFromUtils>,
  socket: { current: StagedSocket | null },
) {
  return useMemo(() => {
    // As the sync library builds its own connection, with its two names for this page.
    return (query: { sessionId: string; storeId: string }) => {
      const address = new URL(uri)
      address.searchParams.set('sessionId', query.sessionId)
      address.searchParams.set('storeId', query.storeId)
      const held = take_saved(saved, screen, session)
      const stream = held.pending?.store

      // The Mac's screen takes a drawing whole: it is quick, and its picture is of all of it.
      if (renders) {
        const direct = push_stream(
          watched(new ClientWebSocketAdapter(() => road_socket(address.href))),
          stream, held,
        ) as Socket & { pushStoreId?: string }
        return direct
      }

      // Only an empty page asks for the drawing in parts: its first connection.
      const first = first_address(address, screen, session, held.pending !== null)
      let phase: 'first' | 'reconnect' = 'first'
      const plain = new ClientWebSocketAdapter(async () => {
        const href = phase === 'first' ? first.href : address.href
        phase = 'reconnect'
        return road_socket(href)
      })

      const join = screen === 'draw' && gzip && sdk.getTlsyncProtocolVersion
        ? new SyncJoin(
          first, schema.serialize(), sdk.getTlsyncProtocolVersion(), stream ?? uniqueId(),
        )
        : undefined
      const staged = push_stream(
        watched(new StagedSocket(plain, after_paint, loading.whole, join)), stream, held,
      )
      socket.current = staged
      loading.finish = () => staged.finish()
      return staged
    }
  }, [uri, renders, loading, session, screen, schema])
}

export function use_board_store(screen: 'draw' | 'guest', session: string) {
  const renders = screen === 'draw' && local_editor
  const saved = useRef<Saved | null>(null)
  const uri = board_uri('draw', session, renders)
  // With a current user the canvas would write a record of them on every opening.
  const { reads, asset_store } = use_canvas_media(session)
  const users = useMemo(() => ({ currentUser: atom<TLUser | null>('board user', null) }), [])

  const schema = useTLSchemaFromUtils({})
  const socket = useRef<StagedSocket | null>(null)
  const loading = useMemo<BoardLoading>(
    () => ({
      whole: atom('board whole', true),
      front: () => socket.current?.front ?? null,
      finish: () => {},
    }),
    [uri],
  )
  const connect = use_connect(uri, renders, loading, saved, screen, session, schema, socket)
  // The board speaks to the local editor over this connection only to ask it to render something.
  const heard = useMemo(
    () => (data: unknown) => (renders ? render_heard(session, data) : undefined),
    [renders, session],
  )
  useLayoutEffect(() => {
    const held = store
    return () => {
      try {
        held?._flushHistory()
      } catch {}
    }
  })
  const board = useSync({
    schema, connect, assets: asset_store, users, onCustomMessageReceived: heard,
  })
  // What the canvas mounts asks whether the drawing is whole.
  const store = board.status === 'synced-remote' ? board.store : null
  if (store !== null) {
    loadings.set(store, loading)
    media_reads.set(store, reads)
  }

  useLayoutEffect(() => {
    if (store) prepare_page(store, screen, session)
  }, [store, screen, session])
  useEffect(() => {
    if (!store) return undefined
    return store_watched(store, socket.current, take_saved(saved, screen, session))
  }, [store, session, screen])
  useEffect(() => {
    return () => {
      const held = saved.current
      if (held === null || held.pending === null || held.applied) return
      strokes_return(held.key, held.pending)
    }
  }, [])
  return board
}

const is_plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
function merged(current: unknown, from: unknown, to: unknown): unknown {
  if (!is_plain(from) || !is_plain(to) || !is_plain(current)) return to
  const out: Record<string, unknown> = { ...current }
  for (const k of Object.keys(to)) if (!(k in from) || from[k] !== to[k])
    out[k] = merged(current[k], from[k], to[k])
  for (const k of Object.keys(from)) if (!(k in to)) delete out[k]
  return out
}
function put_pending(store: TLStore, pending: Pending): void {
  const latest = new Map(pending.updated.map(([from, to]) => [from.id, to] as const))
  const gone = new Set(pending.removed.map((r) => r.id as TLRecord['id']))
  const puts: TLRecord[] = []
  for (const r of pending.added) {
    if (store.has(r.id as TLRecord['id']) || gone.has(r.id as TLRecord['id'])) continue
    puts.push((latest.get(r.id) ?? r) as unknown as TLRecord)
  }
  for (const [from, to] of pending.updated) {
    const cur = from.id === to.id && !gone.has(to.id as TLRecord['id'])
      ? store.get(to.id as TLRecord['id']) : undefined
    if (cur !== undefined) puts.push(merged(cur, from, to) as TLRecord)
  }
  const removed = [...gone].filter((id) => store.has(id))
  try {
    if (puts.length) store.put(puts)
    if (removed.length) store.remove(removed)
  } catch {
    return
  }
}
function save_pending(saved: Saved, pending: Pending | null, owner: string): void {
  strokes_write(saved.name, pending, undefined, owner)
}
function store_watched(store: TLStore, socket: StagedSocket | null, saved: Saved) {
  socket?.watch((id) => store.has(id as TLRecord['id']))
  strokes_dismiss(saved.name, saved.pending)
  if (saved.pending !== null && !saved.primed) put_pending(store, saved.pending)
  saved.applied = true
  return strokes_hold(saved.key, (run) => store.listen(run),
    (p, owner) => save_pending(saved, p, owner))
}

// A connection that is made again when an attempt hangs, for as long as it is kept.
function watched<S extends TLPersistentClientSocket<object, object>>(socket: S): S {
  const unwatch = reconnect_watch(socket)

  // When the direct line opens anew, the connection is made again on it (roads.ts).
  const unturn = road_turned(() => socket.restart())
  const close = socket.close.bind(socket)
  assert(typeof unwatch === 'function', 'the watch can be let go')
  socket.close = () => {
    unwatch()
    unturn()
    close()
  }
  return socket
}
