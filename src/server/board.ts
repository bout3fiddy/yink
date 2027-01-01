import type { BoardMember } from '../shared/board_member'
import {
  TLSocketRoom,
  type RoomSnapshot,
  type TLRecordAuthorizer,
  type TLRecordAuthorizers,
  type WebSocketMinimal,
} from '@tldraw/sync-core'
import {
  createTLSchema,
  DocumentRecordType,
  PageRecordType,
  TLDOCUMENT_ID,
  type TLPage,
  type TLRecord,
} from '@tldraw/tlschema'
import { assert, AssertionError } from '../shared/assert'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import { selection_read } from '../shared/chat_selection'
import * as canvas_rules from '../shared/canvas_rules'
import type { SketchBounds } from '../shared/canvas_types'
import {
  document_hash_pattern,
  fetch_wait_ms_max,
  fetch_waiters_count_max,
  image_bounds_units_max,
  image_size_bytes_max,
  restart_clock_jump,
  save_delay_ms,
  save_delay_ms_max,
  sessions_count_max,
  sessions_guests_max,
  sync_message_size_bytes_max,
  type Role,
} from '../shared/constants'
import { document_hash, shapes_count, type DocumentRecord } from '../shared/document_hash'
import { grant_open, grant_place_take, grant_places_open, grant_timer, type Grant } from './grant'
import { elapsed_monotonic_ms, type Time, type TimerHandle } from '../shared/time'
import {
  text_code_points_max, type BoardEvent, type EventRequest, type EventState,
} from '../shared/whiteboard'
import { takes_named } from '../shared/take'
import {
  picture_asset, picture_hash_of, pictures_page_max, type Picture,
} from '../shared/board_picture'
import { canvas_video_asset, canvas_video_playable, type CanvasVideo } from '../shared/canvas_video'
import type { VideoKept } from '../shared/chat_video'
import { BoardEvents, chat_pictures, type HandoffCut } from './board_events'
import type { BoardFile } from './board_file'
import { BoardMultiplayer, shape_sanitized } from './board_multiplayer'
import { BoardTakes } from './board_takes'
import { index_key, meta_object_problem, meta_record_migrate } from './canvas_records'
import { shape_guest_planted, shape_is_guest, type GuestStamp } from '../shared/multiplayer'
import { VoiceEarly } from './voice_early'
import {
  BoardPictures,
  pictures_named,
  pictures_on_page,
  sha256,
  type PicturePut,
} from './board_pictures'
import { BoardVideos, videos_shown_named } from './board_videos'
import { BoardRenders, type RenderResult } from './board_renders'
import { PageShots } from './page_shots'
import type { RenderAnswer, RenderAsk } from '../shared/board_render'
import { journal_read, journal_records, NativeScene } from './native_scene'
import { room_view_create, type SceneRecord } from './native_room_view'
import { controls_document_migrate } from './native_view_edit'
import { page_name_clean } from '../shared/page_name'
import { env_ms } from './env_wait'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'
import '../shared/card_geo'

export { StorageError } from './storage'
export type AnswerElapsed = { readonly seq: number; readonly elapsed_ms: number }
export type BoardEnvironment = {
  readonly time: Time
  readonly disk: Disk
  readonly session?: string
  readonly answers_elapsed?: Map<string, Map<string, AnswerElapsed>>
  readonly members?: readonly BoardMember[]
}
export type ImageResult =
  | { kind: 'image'; bytes: Uint8Array; document_hash: string }
  | { kind: 'empty' }
  | { kind: 'stale'; reason: 'stage_absent' | 'stage_slow' | 'busy' }
type Session = { role: Role; renders: boolean; socket: WebSocketMinimal; stop_idle: () => void }
type SyncMeta = { readonly guest: GuestStamp | null; readonly holder: string }
type Opening = {
  file: BoardFile
  discarded: string[]
  room?: TLSocketRoom<TLRecord, SyncMeta>
}
type SyncWrite<T extends TLRecord> = Parameters<TLRecordAuthorizer<T, SyncMeta>>[0]
type Image = { document_hash: string; bytes: Uint8Array }
type DocumentState = { clock: number; hash: string; shapes_count: number }

const schema = createTLSchema()

function canvas_media(pictures: BoardPictures, videos: BoardVideos): canvas_rules.CanvasMedia {
  return {
    picture: (hash) => pictures.info(hash),
    video: (hash) => videos.kept_named(hash),
  }
}

function pictures_recent_kept(
  recent: ReadonlySet<string>,
  records: Iterable<canvas_rules.CanvasRuleRecord | null>,
  session: string,
  media: canvas_rules.CanvasMedia,
): Set<string> {
  const kept = new Set<string>()

  for (const record of records) {
    if (record === null || record.typeName !== 'asset' || record.type !== 'image') continue

    const hash = picture_hash_of(record.id)

    if (hash !== null && recent.has(hash) && canvas_rules.asset_own(record, session, media)) {
      kept.add(hash)
    }
  }

  assert(kept.size <= recent.size, 'kept recent pictures are recent')
  assert([...kept].every((hash) => recent.has(hash)), 'only recent pictures are kept here')
  return kept
}

function proto_key_held(value: object): boolean {
  const pending: object[] = [value]

  while (pending.length > 0) {
    const item = pending.pop()!
    if (Object.hasOwn(item, '__proto__')) return true

    for (const child of Object.values(item)) {
      if (typeof child === 'object' && child !== null) pending.push(child)
    }
  }

  return false
}

const page_idle_ms = 20_000
const page_idle_ms_min = 6_000

export class Board {
  private readonly places = grant_places_open<Session>(sessions_count_max, sessions_guests_max)
  private readonly sessions = this.places.sessions
  private readonly local: Grant
  private readonly waiters = new Set<(result: ImageResult) => void>()
  private document_state_cached: DocumentState | null = null
  private records_cached?: { clock: number; records: DocumentRecord[] }
  private binding_graph_in_push?: Map<string, canvas_rules.CanvasRuleRecord[]>
  private minted_guest_in_push?: boolean
  private guest_count_in_push?: number
  private records_count_in_push?: number
  private pages_count_in_push?: number
  private commit_failed = false
  private closed = false
  private copy_due?: { timer: TimerHandle; deadline_ms: number }
  private readonly page_idle_limit_ms: number
  private readonly clock_opened: number
  private readonly file: BoardFile
  private readonly room: TLSocketRoom<TLRecord, SyncMeta>
  private readonly canvas: canvas_rules.RecordAuthContext
  readonly session: string
  readonly native: NativeScene
  readonly multiplayer: BoardMultiplayer

  readonly page_shots = new PageShots({
    file: () => ({ disk: this.environment.disk, session: this.session }),
    clock: () => this.room.getCurrentDocumentClock(),
    records: () => this.document_records(),
  })

  readonly takes: BoardTakes

  readonly early: VoiceEarly

  readonly videos: BoardVideos

  private readonly renders: BoardRenders

  private constructor(
    private readonly environment: BoardEnvironment,
    opening: Opening,
    snapshot: RoomSnapshot,
    private image: Image | null,
    readonly events: BoardEvents,
    journal: NonNullable<ReturnType<typeof journal_read>>,
    private readonly pictures: BoardPictures,
  ) {
    this.session = environment.session ?? board_default_id
    this.file = opening.file
    const named = () => new Set([...events.videos_open(), ...this.videos_on_canvas()])
    this.videos = new BoardVideos(environment.disk, environment.time, named)
    this.canvas = {
      ...canvas_media(pictures, this.videos),
      session: this.session,
      record_get: (id) => this.room.getRecord(id),
      guest_shapes_count: () => this.guest_count_in_push ??= this.document_records('push')
        .filter((record) => record.typeName === 'shape' && shape_is_guest(record)).length,
      canvas_records_count: () => this.records_count_in_push ??= this.file.canvas_records_count(),
      pages_count: () => this.pages_count_in_push ??= this.document_records('push')
        .filter((record) => record.typeName === 'page').length,
      binding_graph: () => this.binding_graph(),
      minted_guest_present: () => this.minted_guest_in_push ??= this.minted_guest_scan(),
    }

    const authorize = this.authorize
    const authorizeRecord: TLRecordAuthorizers<TLRecord, SyncMeta> = {
      user: authorize, document: authorize, page: authorize,
      asset: authorize, binding: authorize, shape: authorize,
    }
    this.page_idle_limit_ms = env_ms('TLDRAW_SYNC_PAGE_IDLE_MS', page_idle_ms, page_idle_ms_min)
    const clock_read = snapshot.documentClock!
    const notify = {
      changed: () => this.copy_schedule(),
      failed: () => { this.commit_failed = true },
    }
    const opened = opening.file.canvas_open(snapshot, opening.discarded, notify, (storage) => {
      const options = { schema, storage, authorizeRecord, clientTimeout: Infinity }
      opening.room = new TLSocketRoom<TLRecord, SyncMeta>(options)
      const native = NativeScene.open(
        opening.file, opening.room, () => this.copy_now(), journal, environment.disk)
      return { room: opening.room, native }
    })
    this.room = opened.room
    this.native = opened.native
    this.clock_opened = this.room.getCurrentDocumentClock()
    this.local = grant_open({ kind: 'device', id: 'local', time: environment.time })
    this.takes = new BoardTakes(environment.disk, environment.time, () =>
      this.events.takes_unheard().flatMap((event) => takes_named(event.text)))
    this.multiplayer = new BoardMultiplayer(environment.time, environment.disk)
    this.early = new VoiceEarly(() => elapsed_monotonic_ms(environment.time))
    events.videos_shown_by(() => this.videos_on_canvas())
    events.retired_by((event) => {
      const draft = event.approval?.draft
      if (draft !== undefined) this.multiplayer.draft_retired(draft)
    })
    this.renders = new BoardRenders(environment.time)
    assert(board_id_pattern.test(this.session), 'the board session is well formed')
    const records = snapshot.documents.map((document) => document.state)
    const upgraded = this.clock_opened !== clock_read
    assert(this.clock_opened >= clock_read, 'opening never rewinds the room')
    assert(
      upgraded || this.document_state().hash === document_hash(records),
      'room matches the disk',
    )

    this.copy_now()
    assert(this.copy_due === undefined, 'the room opens with a current copy')
  }

  static verify_native(disk: Disk): void {
    room_read(disk)
  }

  static initialize_native(disk: Disk, room_epoch: string, id_namespace: string): void {
    assert(disk.read('board.snapshot') === null, 'only a new room is initialized')
    assert(disk.read('native.journal') === null, 'never replace an existing native identity')
    const records = [
      DocumentRecordType.create({ id: TLDOCUMENT_ID }),
      PageRecordType.create({
        id: PageRecordType.createId('page'),
        name: 'Page 1',
        index: 'a1' as TLPage['index'],
      }),
    ]
    const snapshot = {
      clock: 0,
      schema: schema.serialize(),
      documents: records.map((state) => ({ state, lastChangedClock: 0 })),
    }
    assert(shapes_count(records) === 0, 'new rooms contain no ink')
    const payload = new TextEncoder().encode(JSON.stringify(snapshot))
    snapshot_save(disk, envelope_encode({ kind: 'board', label: '-', payload }))
    NativeScene.create_file(disk, { room_epoch, id_namespace })
  }

  static open(environment: BoardEnvironment, cut?: HandoffCut): Board {
    const file = environment.disk.board_active(true)
    assert(file !== undefined, 'an open board holds its database connection')
    const opening: Opening = { file, discarded: [] }
    try {
      const { journal, snapshot: saved } = room_read(environment.disk)
      const image = image_read(environment.disk)
      const events = BoardEvents.open(environment.disk, cut, environment.members)
      const session = environment.session ?? board_default_id

      const pictures = BoardPictures.open(environment.disk, environment.time)
      const saved_documents = saved.documents.map((document) => {
        const state = meta_record_migrate(document.state) as TLRecord
        return state === document.state ? document : { ...document, state }
      })
      const states = saved_documents.map((document) => document.state)
      const records = [...states, ...journal_records(journal)]
      const named = pictures_named(records)
      const talk = events.chat()
      const said = chat_pictures(talk.events, talk.messages)
      const shown = videos_shown_named(records)
      const videos = new BoardVideos(environment.disk, environment.time, () => shown)
      const media = canvas_media(pictures, videos)
      const recent = pictures_recent_kept(pictures.unexpired(), records, session, media)
      const stayed = new Set([...named, ...said, ...recent])
      const shown_videos = new Set([...shown, ...videos.unexpired()])
      const kept = { ...media, pictures_named: stayed, videos_shown: shown_videos }
      const documents = saved_documents.filter(({ state }) => {
        if (canvas_rules.record_stays(state, session, kept)) return true
        opening.discarded.push(state.id)
        return false
      }).map((document) => {
        const original = document.state as unknown as SceneRecord
        const state = controls_document_migrate(original)
        return state === original ? document : { ...document, state: state as unknown as TLRecord }
      })
      const snapshot = { ...saved, documents }

      for (const event of events.chat().events) {
        const carried = [event.selection, event.crop, event.voice, event.video]
        carried.push(...(event.crops ?? []))

        if (carried.some((attachment) => attachment && attachment.session !== session)) {
          throw new StorageError('Selected chat attachments belong to a different board.')
        }
      }

      const board = new Board(environment, opening, snapshot, image, events, journal, pictures)

      for (const event of events.chat().events) {
        if (event.approval) board.multiplayer.draft_approved(event.approval.draft)
      }
      board.takes_words_keep()
      pictures.keep(stayed)

      board.videos.sweep()
      return board
    } catch (error) {
      opening.room?.close()
      environment.disk.board_active(false)
      throw error
    }
  }

  picture_put(bytes: Uint8Array, page: string | null = null): PicturePut {
    assert(!this.closed, 'pictures are kept only by an open board')
    assert(bytes.byteLength > 0, 'a picture has bytes')

    if (page !== null) {
      const shown = pictures_on_page(this.document_records(), page)

      if (shown.size >= pictures_page_max && !shown.has(sha256(bytes))) return 'page_full'
    }

    const kept_ms = this.environment.time.now_ms()
    const confirm = (picture: Picture) => {
      if (!this.picture_kept(picture.hash)) this.asset_put(picture_asset(this.session, picture))
    }
    let kept = this.pictures.put(bytes, kept_ms, confirm)

    if (kept === 'full' && this.pictures_sweep() > 0) {
      kept = this.pictures.put(bytes, kept_ms, confirm)
    }

    if (typeof kept === 'string') return kept

    assert(this.picture_kept(kept.hash), 'a kept picture has its record on the canvas')
    return kept
  }

  picture_read(hash: string): Uint8Array | null {
    assert(!this.closed, 'pictures are read only from an open board')
    assert(typeof hash === 'string', 'a picture is asked for by name')
    return this.pictures.read(hash)
  }

  picture_info(hash: string): Picture | null {
    assert(!this.closed, 'pictures are asked about only on an open board')
    const picture = this.pictures.info(hash)
    assert(picture === null || picture.hash === hash, 'a picture answers to its own name')
    return picture
  }

  picture_kept(hash: string): boolean {
    assert(!this.closed, 'only an open board is asked what it keeps')
    return canvas_rules.picture_kept(hash, this.canvas)
  }

  video_record_put(video: CanvasVideo): CanvasVideo | 'not_kept' | 'not_playable' {
    assert(!this.closed, 'videos are shown only by an open board')
    if (!this.videos.kept(video)) return 'not_kept'
    if (!canvas_video_playable(video.type)) return 'not_playable'

    if (this.video_shown(video.sha256) === null) {
      this.asset_put(canvas_video_asset(this.session, video))
    }

    assert(this.video_shown(video.sha256) !== null, 'a shown video has its record on the canvas')
    return video
  }

  private asset_put(asset: ReturnType<typeof picture_asset | typeof canvas_video_asset>): void {
    const record = schema.types.asset.validate(asset)
    this.room.storage.transaction((tx) => {
      const before = tx.getClock()
      tx.set(record.id, record)
      assert(tx.getClock() === before + 1, 'a new asset advances the room clock once')
    })
    this.copy_now()
  }

  video_shown(hash: string): VideoKept | null {
    assert(!this.closed, 'only an open board is asked what it shows')
    return canvas_rules.video_shown(hash, this.canvas)
  }

  private videos_on_canvas(): Set<string> {
    assert(!this.closed, 'only an open board is asked what it shows')
    const retained = this.native.records_retained()
    const shown = videos_shown_named([...this.document_records(), ...retained])
    assert(shown.size <= retained.length + this.document_records().length, 'a shape shows one')
    return shown
  }

  private pictures_sweep(): number {
    assert(!this.closed, 'only an open board lets pictures go')
    const documents = this.document_records()
    const records = [...documents, ...this.native.records_retained()]
    const recent = pictures_recent_kept(
      this.pictures.unexpired(),
      records,
      this.session,
      this.canvas,
    )
    const { events, messages } = this.events.chat()
    const said = chat_pictures(events, messages)
    const named = new Set([...pictures_named(records), ...said, ...recent])
    const shown = new Set([...videos_shown_named(records), ...this.videos.unexpired()])
    const kept = { ...this.canvas, pictures_named: named, videos_shown: shown }
    this.room.storage.transaction((tx) => {
      for (const record of documents) {
        if (canvas_rules.record_stays(record, this.session, kept)) continue
        assert(record.typeName === 'asset', 'a media sweep can only remove assets')
        tx.delete(record.id)
      }
    })
    this.copy_now()
    const dropped = this.pictures.keep(named)
    assert(dropped >= 0, 'a sweep never adds a picture')
    return dropped
  }

  private minted_guest_scan(): boolean {
    assert(!this.closed, 'only an open board scans for minted guests')
    const records = [...this.document_records('push'), ...this.native.records_retained()]
    return records.some((record) => shape_guest_planted(record))
  }

  private readonly authorize = <T extends TLRecord>(args: SyncWrite<T>): T | null => {
    if (args.next !== null && proto_key_held(args.next)) return null
    if (shape_guest_planted(args.prev) || shape_guest_planted(args.next)) {
      this.minted_guest_in_push = true
    }
    const write = { ...args, guest: args.session.meta.guest }
    if (
      args.type === 'update' &&
      write.guest !== null &&
      args.next.typeName === 'shape' &&
      args.next.meta !== null &&
      typeof args.next.meta === 'object' &&
      'sketch' in args.next.meta
    ) {
      return null
    }
    const decision = canvas_rules.record_authorize<T>(write, this.canvas)
    if (decision.kind === 'refused') return null
    if (args.next !== null && meta_object_problem(decision.record) !== null) return null
    if (decision.kind === 'stamped') {
      assert(args.type === 'create', 'the room can rewrite only a new record')
      assert(write.guest !== null && args.next.typeName === 'shape', 'only guest ink is stamped')
      assert(this.guest_count_in_push !== undefined, 'a new mark passed the guest limit')
      this.guest_count_in_push++
    }
    if (args.type === 'create') {
      if (this.records_count_in_push !== undefined) this.records_count_in_push++
      if (args.next.typeName === 'page' && this.pages_count_in_push !== undefined) {
        this.pages_count_in_push++
      }
    } else if (args.type === 'delete') {
      if (this.records_count_in_push !== undefined) this.records_count_in_push--
      if (args.prev.typeName === 'page' && this.pages_count_in_push !== undefined) {
        this.pages_count_in_push--
      }
      if (args.prev.typeName === 'shape' && this.guest_count_in_push !== undefined) {
        this.guest_count_in_push--
      }
    }
    this.binding_graph_update(args.prev, args.next)
    return decision.record
  }

  private binding_graph(): ReadonlyMap<string, readonly canvas_rules.CanvasRuleRecord[]> {
    if (this.binding_graph_in_push === undefined) {
      const graph = new Map<string, canvas_rules.CanvasRuleRecord[]>()
      for (const record of this.document_records('push')) {
        if (record.typeName !== 'binding') continue
        this.binding_graph_add(graph, record as unknown as canvas_rules.CanvasRuleRecord)
      }
      this.binding_graph_in_push = graph
    }
    return this.binding_graph_in_push
  }

  private binding_graph_add(
    graph: Map<string, canvas_rules.CanvasRuleRecord[]>,
    record: canvas_rules.CanvasRuleRecord,
  ): void {
    if (typeof record.fromId !== 'string' || typeof record.toId !== 'string') return
    const edges = graph.get(record.fromId)
    if (edges === undefined) graph.set(record.fromId, [record])
    else edges.push(record)
  }

  private binding_graph_update(prev: TLRecord | null, next: TLRecord | null): void {
    const graph = this.binding_graph_in_push
    if (graph === undefined) return
    for (const record of [prev, next]) {
      if (record?.typeName !== 'binding') continue
      const binding = record as unknown as canvas_rules.CanvasRuleRecord
      if (typeof binding.fromId !== 'string') continue
      const edges = graph.get(binding.fromId)
      if (edges === undefined) continue
      const kept = edges.filter((edge) => edge.id !== binding.id)
      if (kept.length === 0) graph.delete(binding.fromId)
      else graph.set(binding.fromId, kept)
    }
    if (next?.typeName === 'binding') {
      this.binding_graph_add(graph, next as unknown as canvas_rules.CanvasRuleRecord)
    }
  }

  session_open(
    session_id: string,
    role: Role,
    socket: WebSocketMinimal,
    guest: GuestStamp | null = null,
    holder?: Grant,
    renders = role === 'stage',
  ): boolean {
    assert(!this.closed, 'board is open')
    assert(session_id.length > 0, 'session id is not empty')
    const prior = this.sessions.get(session_id)?.grant
    const { time } = this.environment
    const grant = holder ?? (!guest ? this.local
      : prior?.kind === 'guest' && prior.id === guest.id ? prior
      : grant_open({ kind: 'guest', id: guest.id, board: this.session, time }))
    assert(grant.board === null || grant.board === this.session, 'a page stays on its board')
    assert((guest !== null) === (grant.kind === 'guest'), 'only guest sockets carry guest ink')
    assert(!guest || guest.id === grant.id, 'a page has its own stamp')
    if (!grant.live) return false
    const session = { role, socket, renders, stop_idle: () => {} }
    const close = () => {
      session.stop_idle()
      return grant.signal.aborted ? this.room.handleSocketClose(session_id) : socket.close()
    }
    if (!grant_place_take(this.places, grant, session_id, close, session).ok) return false

    this.room.handleSocketConnect({
      sessionId: session_id,
      socket,
      isReadonly: role === 'stage',
      meta: { guest, holder: grant.kind + ':' + grant.id },
    })
    this.page_idle_arm(session_id)
    assert(this.sessions.size <= sessions_count_max, 'sessions are bounded')
    return true
  }

  private connection(session_id: string, socket: WebSocketMinimal) {
    const current = this.sessions.get(session_id)
    if (current === undefined) return 'absent'
    return current.data.socket === socket ? 'current' : 'replaced'
  }

  private readonly page_idle_arm = (session_id: string): void => {
    const place = this.sessions.get(session_id)
    assert(place !== undefined, 'only a page with a place has its silence counted')
    place.data.stop_idle()
    const stop = grant_timer(place.grant, () => this.page_idle_close(session_id),
      this.page_idle_limit_ms)
    if (stop !== null) place.data.stop_idle = stop
  }

  private readonly page_idle_close = (session_id: string): void => {
    const place = this.sessions.get(session_id)
    assert(place !== undefined, 'a timer only lets go of a place still held')
    this.room.handleSocketClose(session_id)
    place.data.socket.close()
  }

  private session_release(session_id: string): void {
    const place = this.sessions.get(session_id)
    assert(place !== undefined, 'a page is released where it holds a place')
    place.data.stop_idle()
    place.release()
    assert(!this.sessions.has(session_id), 'the place is given up')
  }

  session_message(session_id: string, socket: WebSocketMinimal, message: string): void {
    assert(!this.closed, 'board is open')
    assert(session_id.length > 0, 'messages identify their connection')
    assert(message.length <= sync_message_size_bytes_max, 'message is bounded')

    if (socket.readyState !== WebSocket.OPEN) return

    if (this.connection(session_id, socket) !== 'current') return
    this.commit_failed = false
    this.page_idle_arm(session_id)
    this.binding_graph_in_push = undefined
    this.minted_guest_in_push = undefined
    this.guest_count_in_push = undefined
    this.records_count_in_push = undefined
    this.pages_count_in_push = undefined
    try {
      this.room.handleSocketMessage(session_id, message)
    } finally {
      this.binding_graph_in_push = undefined
      this.minted_guest_in_push = undefined
      this.guest_count_in_push = undefined
      this.records_count_in_push = undefined
      this.pages_count_in_push = undefined
    }
    if (!this.commit_failed || this.connection(session_id, socket) !== 'current') return

    this.session_release(session_id)
    assert(!this.sessions.has(session_id), 'the failed writer has a place to reconnect')
    try {
      socket.close(1013, 'The board could not save the change.')
    } finally {
      this.room.closeSession(session_id)
    }
  }

  session_close(session_id: string, socket: WebSocketMinimal): void {
    assert(session_id.length > 0, 'a close identifies its connection')

    if (!this.closed && this.connection(session_id, socket) === 'current') {
      this.session_release(session_id)
      this.room.handleSocketClose(session_id)
    }
  }

  idle(): boolean {
    assert(!this.closed, 'only open rooms can be considered for eviction')
    assert(this.waiters.size <= fetch_waiters_count_max, 'waiting image readers are bounded')
    const waiting = this.waiters.size > 0 || !this.renders.idle()
    return this.sessions.size === 0 && !waiting
  }

  sessions_count(role: Role): number {
    let count = 0

    for (const { data } of this.sessions.values()) {
      if (role === 'stage' ? data.renders : data.role === role) count += 1
    }

    assert(count <= this.sessions.size, 'a role is a subset of sessions')
    return count
  }

  viewers_count(): number {
    assert(this.sessions.size >= 0, 'viewer count is non-negative')
    assert(this.sessions.size <= sessions_count_max, 'viewers fit the session cap')
    return this.sessions.size
  }

  document_state(): DocumentState {
    const clock = this.room.getCurrentDocumentClock()
    const cached = this.document_state_cached

    if (cached && cached.clock === clock) return cached

    const records = this.document_records()
    const state = { clock, hash: document_hash(records), shapes_count: shapes_count(records) }
    assert(state.shapes_count < records.length, 'a board holds more than its shapes')
    assert(document_hash_pattern.test(state.hash), 'hash is well formed')
    this.document_state_cached = state
    return state
  }

  shapes(): DocumentRecord[] {
    const shapes = this.document_records().filter((record) => record.typeName === 'shape')
    assert(shapes.length === this.document_state().shapes_count, 'shapes are counted once')
    return shapes
  }

  page_name(id: string): string | null {
    const page = this.room.getRecord(id) as { typeName?: unknown; name?: unknown } | undefined

    if (page?.typeName !== 'page' || typeof page.name !== 'string') return null

    return page_name_clean(page.name)
  }

  page_names(): string[] {
    type Page = { typeName: string; name?: unknown; index?: unknown }
    const pages = (this.document_records() as Page[]).filter((one) => one.typeName === 'page')
    const placed = pages.sort((a, b) => (String(a.index) < String(b.index) ? -1 : 1))
    const names = placed.map((page) => page_name_clean(String(page.name ?? '')) ?? '–')
    assert(names.length === pages.length, 'every page has a name to show')
    assert(names.every((name) => !name.includes('\n')), 'a name is one line')
    return names
  }

  native_document_meta(): unknown {
    const document = this.room.getRecord(TLDOCUMENT_ID)
    assert(document !== undefined, 'a board has its document')
    assert(document.typeName === 'document', 'the document id names the document')
    return (document as { meta?: unknown }).meta
  }

  private document_records(view: 'committed' | 'push' = 'committed'): DocumentRecord[] {
    const clock = this.room.getCurrentDocumentClock()
    if (this.records_cached?.clock === clock) return this.records_cached.records

    const snapshot = this.room.getCurrentSnapshot()
    assert(snapshot.documentClock === clock, 'the records belong to the clock used to cache them')
    const records = snapshot.documents.map((document) => document.state)
    if (view === 'committed') this.records_cached = { clock, records }
    return records
  }

  image_put(hash: string, bytes: Uint8Array, bounds: SketchBounds | null = null): boolean {
    assert(!this.closed, 'images are uploaded only to an open board')
    assert(document_hash_pattern.test(hash), 'an uploaded image identifies its document')
    assert(bytes.byteLength > 0, 'only a rendered image can replace the current one')
    assert(bytes.byteLength <= image_size_bytes_max, 'an image is bounded')
    assert(bounds === null || bounds_valid(bounds), 'bounds are a finite rectangle')

    const current = this.document_state().hash

    if (this.image?.document_hash === current && hash !== current) return false

    const encoded = envelope_encode({ kind: 'image', label: hash, payload: bytes })
    this.environment.disk.write_atomic('drawing.image', encoded)
    this.image = { document_hash: hash, bytes }
    const result = this.image_current()

    if (result.kind === 'stale') return true

    for (const settle of this.waiters) settle(result)

    assert(this.waiters.size === 0, 'every image waiter was settled')
    return true
  }

  image_get(grant = this.local): Promise<ImageResult> {
    assert(!this.closed, 'board is open')
    const result = this.image_current()

    if (result.kind !== 'stale') return Promise.resolve(result)

    if (this.sessions_count('stage') === 0) {
      return Promise.resolve({ kind: 'stale', reason: 'stage_absent' })
    }

    if (this.waiters.size === fetch_waiters_count_max) {
      return Promise.resolve({ kind: 'stale', reason: 'busy' })
    }

    return new Promise((resolve) => {
      let cancel: (() => void) | null = null, detach: (() => void) | null = null
      const settle = (outcome: ImageResult) => {
        if (!this.waiters.delete(settle)) return
        cancel?.()
        detach?.()
        resolve(outcome)
      }
      this.waiters.add(settle)
      cancel = grant_timer(grant, () => settle(this.image_current()), fetch_wait_ms_max)
      detach = grant.own(() => settle({ kind: 'stale', reason: 'busy' }))
      assert(this.waiters.size <= fetch_waiters_count_max, 'waiters are bounded')
    })
  }

  render(ask: RenderAsk, grant?: Grant): Promise<RenderResult> {
    assert(!this.closed, 'only an open board renders')
    const request = {
      ...ask,
      type: 'render' as const,
      id: crypto.randomUUID(),
      document_hash: this.document_state().hash,
    }
    return this.renders.ask(request, (message) => {
      let reached = 0

      for (const [session_id, session] of this.sessions) {
        if (!session.data.renders) continue

        this.room.sendCustomMessage(session_id, message)
        reached += 1
      }

      assert(reached <= this.sessions.size, 'a request reaches only open stages')
      return reached
    }, grant)
  }

  render_answer(id: string, answer: RenderAnswer): boolean {
    assert(!this.closed, 'only an open board takes an answer')
    assert(typeof id === 'string', 'an answer names its request')
    return this.renders.answer(id, answer)
  }

  shapes_missing(ids: readonly string[]): string[] {
    assert(!this.closed, 'only an open board is asked what it holds')
    const missing = ids.filter((id) => this.room.getRecord(id)?.typeName !== 'shape')
    assert(missing.length <= ids.length, 'only named ids are missing')
    return missing
  }

  image_current(): ImageResult {
    const state = this.document_state()

    if (state.shapes_count === 0) return { kind: 'empty' }

    if (this.image && this.image.document_hash === state.hash) {
      assert(this.image.bytes.byteLength > 0, 'an available rendering contains image bytes')
      return { kind: 'image', ...this.image }
    }

    return { kind: 'stale', reason: 'stage_slow' }
  }

  queue_event(
    hash: string | null,
    request: EventRequest = {},
    png?: string,
    shared = false,
    picture?: string,
    more?: readonly string[],
  ) {
    assert(!this.closed, 'an evicted board cannot queue chat')
    const sketch = request.include_sketch !== false
    assert(sketch === (hash !== null), 'a sketch is named exactly when it goes')
    const selection = request.selection
    assert(!selection || !sketch, 'a scoped attachment never authorizes a whole sketch')
    const carried = request.voice ?? request.video ?? (selection ? undefined : request.crop)
    const named =
      carried?.sha256.slice(0, 16) ?? selection?.hash ?? hash ?? this.document_state().hash
    const replay = this.events.replay('sketch_notify', named, request)

    if (replay !== null) return replay

    if (request.video && !this.videos.kept(request.video)) return 'video_missing'

    if (selection && selection.session !== this.session) return 'stale_selection'

    const selected_shapes =
      selection && selection_read(selection.ids, (id) => this.room.getRecord(id))

    if (typeof selected_shapes === 'string') return selected_shapes

    if (selected_shapes && document_hash(selected_shapes) !== named) return 'stale_selection'

    if (
      selected_shapes &&
      !request.text?.trim() &&
      selected_shapes.every((shape) => shape_is_guest(shape))
    ) {
      return 'stale_selection'
    }

    const current = sketch ? this.document_state() : null

    if (current && current.hash !== named) return 'syncing'

    assert(!current || !selected_shapes, 'a selection is independent of unrelated room changes')
    const context = {
      shared,
      png,
      picture,
      more,
      revision_sent: this.native.revision,
      shapes_count: current?.shapes_count,
      selected_shapes,
      heard: this.takes_heard_words(request.text),
    }
    const now = this.environment.time.now_ms()
    const result = this.events.queue(
      'sketch_notify',
      named,
      now,
      crypto.randomUUID(),
      request,
      context,
    )
    assert(this.native.revision === context.revision_sent, 'a Send is never an edit')

    if (typeof result !== 'string') this.takes_words_keep()

    return result
  }

  queue_accepted_guest_draft(
    draft: {
      readonly request_id: string
      readonly text: string
      readonly guest_name: string
      readonly approval: NonNullable<BoardEvent['approval']>
      readonly shapes: readonly DocumentRecord[]
    },
    shared = false,
  ) {
    assert(!this.closed, 'an evicted board cannot queue an accepted draft')
    assert(draft.text.length > 0, 'an accepted guest draft carries words')
    const frozen = [...new Map(draft.shapes.map((shape) => [shape.id, shape])).values()]
      .map((shape) => shape.typeName === 'shape' ? shape_sanitized(shape) : shape)
    const order = frozen
      .map((shape, at) => ({ at, index: (shape as { index?: unknown }).index }))
      .filter((entry): entry is { at: number; index: string } => typeof entry.index === 'string')
      .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : a.at - b.at))
    const safe = new Map(order.map((entry, rank) => [entry.at, index_key(rank)] as const))
    const shapes = frozen.map((shape, at) => ({
      ...shape,
      index: safe.get(at) ?? 'a0',
    }))
    const has_shapes = shapes.length > 0
    const hash = has_shapes ? document_hash(shapes) : this.document_state().hash
    const selection = has_shapes
      ? { session: this.session, ids: shapes.map((s) => s.id), hash }
      : undefined
    const request: EventRequest = {
      request_id: draft.request_id,
      text: draft.text,
      guest_name: draft.guest_name,
      include_sketch: false,
      ...(selection !== undefined && { selection }),
    }
    const context = {
      shared,
      revision_sent: this.native.revision,
      approval: draft.approval,
      heard: this.takes_heard_words(draft.text),
      ...(has_shapes && { selected_shapes: [...shapes] }),
    }
    const queued = this.events.queue(
      'sketch_notify',
      hash,
      this.environment.time.now_ms(),
      crypto.randomUUID(),
      request,
      context,
    )
    if (typeof queued !== 'string') this.takes_words_keep()
    return queued
  }

  takes_words_keep(): void {
    assert(!this.closed, 'board is open')

    for (const event of this.events.takes_unheard()) {
      const words = this.takes_heard_words(event.text)

      if (words === undefined) continue

      try {
        this.events.takes_heard(event.id, words)
      } catch (error) {
        if (error instanceof AssertionError) throw error
      }
    }
  }

  private takes_heard_words(text: string | undefined): string | undefined {
    const named = takes_named(text)
    const said = named.map((id) => this.takes.said(id))
    assert(said.length === named.length, 'each take named is asked its words')

    if (said.some((words) => words === null)) return undefined

    const joined = said.join(' ').replace(/\s+/gu, ' ').trim()
    const all = [...joined]
    const words = all.length <= text_code_points_max
      ? joined
      : `${all.slice(0, text_code_points_max - 1).join('').trimEnd()}…`
    assert([...words].length <= text_code_points_max, 'the words fit a request')
    return words === '' ? undefined : words
  }

  ask(
    by: BoardMember,
    to: BoardMember,
    request_id: string,
    text: string,
    from?: { board: string; held: number },
    waited_on = false,
  ) {
    assert(!this.closed, 'an evicted board cannot queue chat')
    assert(from === undefined ? by.id !== to.id : from.board !== this.session, 'asks another')
    const request = { request_id, text, include_sketch: false }
    const now = this.environment.time.now_ms()
    const hash = this.document_state().hash
    const id = crypto.randomUUID()
    const result =
      from === undefined
        ? this.events.ask({ by, to }, hash, now, id, request, undefined, waited_on)
        : this.events.ask(
            { by, to, board: from.board },
            hash,
            now,
            id,
            request,
            from.held,
            waited_on,
          )
    assert(typeof result === 'string' || result.asked?.to.id === to.id, 'asked of the one named')
    return result
  }

  say(key: string, text: string, author?: BoardMember) {
    assert(!this.closed, 'board is open')
    return this.events.say(key, text, this.environment.time.now_ms(), author)
  }

  event_ack(
    id: string,
    state: EventState,
    message?: string,
    member?: string,
    draft?: string,
    heard?: string,
    said?: string,
    turn?: BoardEvent['turn'],
    rebind?: boolean,
  ) {
    assert(!this.closed, 'board is open')
    const revision = this.native.revision
    const prior = this.events.chat().events.find((event) => event.id === id)
    const now_ms = this.environment.time.now_ms()
    const elapsed_ms = this.environment.time.elapsed_ms()
    const answered = {
      turn,
      rebind,
      revision,
      now_ms,
      page: (event: BoardEvent) => this.native.answer_page(event, revision),
    }
    const result = this.events.ack(id, state, message, answered, member, draft, heard, said)
    assert(typeof result === 'string' || result.id === id, 'an acknowledgement names its event')
    const answers = this.environment.answers_elapsed?.get(this.session)
    if (
      answers !== undefined &&
      typeof result !== 'string' &&
      result.answer_seq !== undefined &&
      prior?.answer_seq !== result.answer_seq
    ) {
      const live = new Set(this.events.chat().events.map((event) => event.id))
      for (const id of [...answers.keys()]) if (!live.has(id)) answers.delete(id)
      answers.set(result.id, { seq: result.answer_seq, elapsed_ms })
    }
    return result
  }

  event_stop(id: string, along: readonly string[] = [], ended?: BoardEvent[]) {
    assert(!this.closed, 'board is open')
    const result = this.events.stop(id, this.environment.time.now_ms(), along, ended)
    assert(typeof result === 'string' || result.id === id, 'a stop names its request')
    return result
  }

  event_check(id: string, checked: boolean) {
    assert(!this.closed, 'board is open')
    const result = this.events.check(id, checked, this.environment.time.now_ms())
    assert(typeof result === 'string' || result.id === id, 'a tick names its request')
    return result
  }

  private copy_schedule(retry_ms = 0): void {
    assert(!this.closed, 'only a live room can owe a copy')
    const { time } = this.environment
    const now_ms = time.elapsed_ms()
    const deadline_ms = this.copy_due?.deadline_ms ?? now_ms + save_delay_ms_max
    if (this.copy_due) time.timeout_clear(this.copy_due.timer)
    const delay_ms = deadline_ms > now_ms
      ? Math.min(save_delay_ms, deadline_ms - now_ms)
      : retry_ms
    assert(delay_ms >= 0 && delay_ms <= save_delay_ms, 'a copy is never postponed past its delay')
    const timer = time.timeout_set(() => this.copy_later(), delay_ms)
    this.copy_due = { deadline_ms, timer }
  }

  private copy_later(): void {
    assert(this.copy_due !== undefined, 'the timer makes a copy that is owed')
    try {
      this.copy_now()
    } catch (error) {
      if (error instanceof AssertionError) throw error
      assert(this.copy_due !== undefined, 'a failed copy is still owed')
    }
  }

  private copy_now(): void {
    assert(!this.closed, 'only an open room is copied')
    const { disk, time } = this.environment
    const due = this.copy_due
    if (due) time.timeout_clear(due.timer)
    this.copy_due = undefined
    try {
      const current = disk.read('board.snapshot')
      assert(current !== null, 'the open room has a committed canvas')
      snapshot_save(disk, current)
      this.native.copy_to(disk)
    } catch (error) {
      if (due) {
        this.copy_due = due
        this.copy_schedule(save_delay_ms)
      }
      throw error
    }
  }

  close(): void {
    assert(!this.closed, 'an open board is closed once')
    if (this.copy_due) this.copy_now()
    assert(!this.copy_due, 'an orderly close leaves the old snapshot current')
    this.page_shots.save(this.room.getCurrentDocumentClock() !== this.clock_opened)
    this.destroy()
  }

  destroy(): void {
    assert(!this.closed, 'board is destroyed once')
    this.closed = true
    if (this.copy_due) this.environment.time.timeout_clear(this.copy_due.timer)
    this.copy_due = undefined

    for (const settle of this.waiters) settle({ kind: 'stale', reason: 'busy' })

    this.renders.close()
    for (const place of this.sessions.values()) {
      place.data.stop_idle()
      place.release()
    }
    this.room.close()
    this.environment.disk.board_active(false)
    assert(this.waiters.size === 0, 'no image fetch is left waiting')
    assert(this.room.isClosed(), 'the room is closed')
  }
}

function snapshot_save(disk: Disk, bytes: Uint8Array): void {
  assert(envelope_decode(bytes, 'board').ok, 'the snapshot copy decodes')
  disk.write_atomic('board.snapshot', bytes)
}

function room_read(disk: Disk) {
  const journal = journal_read(disk)
  const bytes = disk.read('board.snapshot')

  if (!journal || !bytes)
    throw new StorageError('Missing native journal or snapshot. Restore storage.')

  for (const name of [
    'cleaned.state',
    'ideas.state',
    'interpretation.archive',
    'ideas.archive',
    'canvas.archive',
  ] as const) {
    if (disk.read(name) !== null) throw new StorageError(`Unexpected native board file: ${name}.`)
  }

  const decoded = envelope_decode(bytes, 'board')

  if (!decoded.ok) throw new StorageError(`board.snapshot is damaged: ${decoded.reason}`)

  let snapshot: RoomSnapshot

  try {
    snapshot = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload),
    )
  } catch {
    throw new StorageError('board.snapshot is not UTF-8 JSON.')
  }

  const saved_clock = snapshot?.clock ?? snapshot?.documentClock ?? NaN
  const clock = Math.max(saved_clock, snapshot?.documentClock ?? 0) + restart_clock_jump

  if (
    !Array.isArray(snapshot?.documents) ||
    !Number.isSafeInteger(saved_clock) ||
    !Number.isSafeInteger(clock) ||
    snapshot.documents.some((item) => !item?.state)
  ) {
    throw new StorageError('Invalid saved room or restart clock.')
  }

  const view = room_view_create(snapshot, journal.room_epoch)

  if (
    !view.ok ||
    !view.view.documents.has(TLDOCUMENT_ID) ||
    !snapshot.documents.some(({ state }) => state.typeName === 'page')
  ) {
    throw new StorageError('Invalid native room records.')
  }

  assert(clock > saved_clock, 'a restarted room cannot reuse a previous timeline')
  return {
    journal,

    snapshot: {
      ...snapshot,
      clock,
      documentClock: clock,
      tombstones: {},
      tombstoneHistoryStartsAtClock: clock,
    },
  }
}

function image_read(disk: Disk): Image | null {
  const bytes = disk.read('drawing.image')

  if (bytes === null) return null

  const decoded = envelope_decode(bytes, 'image')

  if (!decoded.ok || !document_hash_pattern.test(decoded.envelope.label)) return null

  if (decoded.envelope.payload.byteLength === 0) return null

  return { document_hash: decoded.envelope.label, bytes: decoded.envelope.payload }
}

export function bounds_valid(value: unknown): value is SketchBounds {
  if (value === null || typeof value !== 'object') return false

  const bounds = value as Record<string, unknown>
  const finite = [bounds.x, bounds.y, bounds.w, bounds.h].every((number) => {
    return (
      typeof number === 'number' &&
      Number.isFinite(number) &&
      Math.abs(number) <= image_bounds_units_max
    )
  })
  return finite && (bounds.w as number) >= 0 && (bounds.h as number) >= 0
}
