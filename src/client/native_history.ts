import {
  atom,
  isEqual,
  TLDOCUMENT_ID,
  type Atom,
  type Editor,
  type RecordsDiff,
  type TLRecord,
} from 'tldraw'
import {
  batch_current,
  history_entries_max,
  history_manager,
  history_replaced,
  local_batch,
  open_ink,
  scene_changed,
  scene_depth,
  type Replacements,
} from './native_local_history'
import { assert } from '../shared/assert'
import { page_write } from './page_generation'
import { board_query } from '../shared/board_session'
import {
  native_marker_read,
  native_route_revert,
  native_trail_max,
  native_trail_read,
} from '../shared/native_scene'
import { whiteboard_path } from '../shared/whiteboard'
import {
  flow_answered,
  flow_ask,
  flow_available,
  flow_boundary,
  flow_create,
  flow_dequeue,
  flow_edited,
  flow_end,
  flow_expire,
  flow_marker,
  flow_next,
  flow_tap,
  flow_timed_out,
  type Direction,
  type Effect,
  type Flow,
  type HistoryEvent,
  type Local,
  type Result,
  type RevertAnswer,
} from './native_history_flow'
import { native_steps_max, type Next } from './native_timeline'

export * from './native_timeline'
export type { HistoryEvent, RevertAnswer } from './native_history_flow'

assert(native_trail_max <= native_steps_max, 'every revision a trail names can be held')

export type Revert = (sequence: number, seen: number) => Promise<RevertAnswer>

export function revert_request(session: string): Revert {
  return async (sequence, seen) => {
    assert(Number.isSafeInteger(sequence) && sequence >= 1, 'a revert names one revision')
    let response: Response

    try {
      const route = `${whiteboard_path}${native_route_revert}?${board_query(session)}`
      response = await page_write(route, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sequence, seen }),
      })
    } catch {
      return { kind: 'failed', message: 'The computer did not answer. Try again.' }
    }

    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
    return revert_answer(response.status, body, sequence, seen)
  }
}

export function revert_answer(
  status: number,
  body: Record<string, unknown> | null,
  sequence: number,
  seen: number,
): RevertAnswer {
  const reverted = body?.sequence
  const valid = typeof reverted === 'number' && Number.isSafeInteger(reverted)
  const ok = status >= 200 && status < 300

  if (ok && valid && reverted === seen + 1 && body?.reverts === sequence) {
    return { kind: 'reverted', sequence: reverted }
  }

  if (status === 409 && body?.code === 'stale_history') {
    return { kind: 'failed', message: 'A newer revision arrived. Check the drawing.' }
  }

  if (status === 409 && body?.code === 'revision_expired') {
    return { kind: 'refused', message: 'That change is too old for the board. It stays.' }
  }

  if (status === 409 || status === 404) {
    return { kind: 'refused', message: 'The agent’s change has changed since. It stays.' }
  }

  return { kind: 'failed', message: 'The computer could not undo that just now. Try again.' }
}

export type HistoryState = {
  readonly undo_next: Next | 'limit'
  readonly redo_next: Next | 'limit'
  readonly undo_depth: number | null
  readonly redo_depth: number | null
  readonly undo_floor: number
  readonly redo_floor: number
  readonly undo_count: number
  readonly redo_count: number
  readonly undo_steps: number
  readonly redo_steps: number
  readonly queued: number
  readonly waiting: boolean
}

export type HistoryProbe = {
  readonly enabled: boolean
  record(event: HistoryEvent, state: HistoryState): void
}

type Interceptable = {
  addHistoryInterceptor(
    fn: (entry: { changes: Changes }, source: 'user' | 'remote') => void,
  ): () => void
}
type Changes = RecordsDiff<TLRecord>
const marker_wait_ms = 10_000
type Methods = Pick<Editor, 'undo' | 'redo' | 'getCanUndo' | 'getCanRedo'>

export function native_history_install(
  editor: Editor,
  revert: Revert,
  notice: (text: string) => void,
  probe: HistoryProbe | null = null,
): () => void {
  return native_history_create(editor, revert, notice, probe).uninstall
}

export function native_history_create(
  editor: Editor,
  revert: Revert,
  notice: (text: string) => void,
  probe: HistoryProbe | null = null,
): { readonly uninstall: () => void; readonly flow: () => Flow } {
  const original: Methods = {
    undo: editor.undo,
    redo: editor.redo,
    getCanUndo: editor.getCanUndo,
    getCanRedo: editor.getCanRedo,
  }
  const history = new NativeHistory(editor, revert, notice, probe)
  const uninstall_interceptor = history.store.addHistoryInterceptor((entry, source) =>
    history.intercept(entry.changes, source),
  )
  const replaced: Methods = {
    undo: () => history.press('undo'),
    redo: () => history.press('redo'),
    getCanUndo: () => history.available('undo'),
    getCanRedo: () => history.available('redo'),
  }
  Object.assign(editor, replaced)
  assert(editor.undo === replaced.undo, 'Undo now runs the shared history')

  const uninstall = () => {
    uninstall_interceptor()
    history.dispose()
    Object.assign(editor, original)
    assert(editor.undo === original.undo, 'the editor has its own Undo again')
  }
  return { uninstall, flow: () => history.flow.get() }
}

class NativeHistory {
  readonly store: Interceptable
  readonly flow: Atom<Flow>
  private readonly history: ReturnType<typeof history_manager>
  private readonly local: Local
  private readonly replacements: Replacements = new WeakMap()

  private phase: 'listening' | 'applying' | 'disposed' = 'listening'
  private reconnecting = false

  private marker_timer: ReturnType<typeof setTimeout> | undefined

  private get disposed(): boolean {
    return this.phase === 'disposed'
  }

  constructor(
    private readonly editor: Editor,
    private readonly revert: Revert,
    private readonly notice: (text: string) => void,
    private readonly probe: HistoryProbe | null,
  ) {
    this.store = editor.store as unknown as Interceptable
    assert(typeof this.store.addHistoryInterceptor === 'function', 'the store has interceptors')

    const history = history_manager(editor)
    this.history = history
    this.local = {
      counts: () => ({ undos: history.getNumUndos(), redos: history.getNumRedos() }),
      depth: (direction, floor) => scene_depth(history, direction, floor),
      open_ink: () => open_ink(history),
    }
    const marker = native_marker_read(editor.store.get(TLDOCUMENT_ID)?.meta)
    this.flow = atom('native history', flow_create(marker === null ? 0 : marker.sequence))
  }

  available(direction: Direction): boolean {
    return !this.disposed && flow_available(this.flow.get(), direction, this.local)
  }

  press(direction: Direction): Editor {
    if (this.disposed) return this.editor

    this.trace(direction, this.flow.get())
    const tap = flow_tap(this.flow.get(), direction, this.local)
    this.apply(tap.result)

    if (!this.disposed && tap.admitted) {
      this.step(direction)
      this.trace('stepped', this.flow.get())
    }

    return this.editor
  }

  private apply(result: Result): void {
    if (this.disposed) return
    this.flow.set(result.flow)

    for (const effect of result.effects) {
      if (this.disposed) return
      this.perform(effect)
    }
  }

  private perform(effect: Effect): void {
    if (effect.kind === 'notice') this.notice(effect.text)
    else if (effect.kind === 'trace') this.trace(effect.event, effect.flow)
    else if (effect.kind === 'request') void this.ask(effect.sequence, effect.seen)
    else if (effect.kind === 'drain') this.drain()
    else if (effect.on) {
      clearTimeout(this.marker_timer)
      this.marker_timer = setTimeout(() => {
        if (!this.disposed) this.apply(flow_timed_out(this.flow.get(), this.local))
      }, marker_wait_ms)
    } else clearTimeout(this.marker_timer)
  }

  private async ask(sequence: number, seen: number): Promise<void> {
    const answer = await this.revert(sequence, seen)

    if (this.disposed) return

    this.apply(flow_answered(this.flow.get(), answer, this.local))
  }

  private trace(event: HistoryEvent, flow: Flow): void {
    if (this.probe === null || !this.probe.enabled) return

    const { timeline } = flow
    const counts = this.local.counts()
    this.probe.record(event, {
      undo_next: flow_next(flow, 'undo', this.local),
      redo_next: flow_next(flow, 'redo', this.local),
      undo_depth: this.local.depth('undo', flow_boundary(timeline, 'undo')),
      redo_depth: this.local.depth('redo', flow_boundary(timeline, 'redo')),
      undo_floor: timeline.undo_floor,
      redo_floor: timeline.redo_floor,
      undo_count: counts.undos,
      redo_count: counts.redos,
      undo_steps: timeline.undos.length,
      redo_steps: timeline.redos.length,
      queued: flow.queued.length,
      waiting: flow.phase.kind !== 'idle',
    })
  }

  private step(direction: Direction): void {
    this.apply(flow_expire(this.flow.get(), direction, this.local))
    this.advance(direction)
    this.apply(flow_expire(this.flow.get(), direction, this.local))
  }

  private advance(direction: Direction): void {
    this.editor.complete()

    const next = flow_next(this.flow.get(), direction, this.local)

    if (next === 'none') return

    if (next === 'agent') {
      this.apply(flow_ask(this.flow.get(), direction, this.local))
      return
    }

    const floor = flow_boundary(this.flow.get().timeline, direction)

    for (let i = 0; next === 'person' && i < history_entries_max; i++) {
      const batch = local_batch(this.history, direction, floor, this.replacements)

      if (batch === null) break

      if (!batch_current(this.editor, batch, direction, this.replacements)) {
        this.end('This edit has changed since. It stays on the board.')
        return
      }

      const edited = scene_changed(batch)
      this.phase = 'applying'

      try {
        this.history[direction]()
      } finally {
        if (!this.disposed) this.phase = 'listening'
      }

      if (this.disposed || edited) return
    }

    this.end('No safe stopping point within the history limit. This edit stays.')
  }

  private end(message: string): void {
    this.apply(flow_end(this.flow.get(), message, this.local))
  }

  dispose(): void {
    this.phase = 'disposed'
    clearTimeout(this.marker_timer)
  }

  private drain(): void {
    queueMicrotask(() => {
      while (!this.disposed) {
        const next = flow_dequeue(this.flow.get(), this.local)

        if (next === null) return

        this.apply(next.result)

        if (next.step) this.step(next.direction)
      }
    })
  }

  intercept(changes: Changes, source: 'user' | 'remote'): void {
    if (this.disposed) return
    if (source === 'remote') {
      const change = changes.updated[TLDOCUMENT_ID]
      const document = change?.[1] ?? changes.added[TLDOCUMENT_ID]
      const marker = native_marker_read(document?.meta)

      if (marker === null) {
        if (!this.sync_reconciles(changes)) {
          const ids = new Set([
            ...Object.keys(changes.updated),
            ...Object.keys(changes.removed),
          ].filter((id) => id !== TLDOCUMENT_ID))
          history_replaced(this.history, ids, this.replacements)
        }
        return
      }

      const trail = () => native_trail_read(document?.meta, marker)
      this.apply(flow_marker(this.flow.get(), marker, trail, this.local))
      return
    }

    if (this.phase !== 'listening' || !scene_changed(changes)) return
    if (this.history.state === 'paused') return

    this.apply(flow_edited(this.flow.get(), this.ink_continues(changes), this.local))
  }

  private sync_reconciles(changes: Changes): boolean {
    type Client = {
      isConnectedToRoom?: boolean
      speculativeChanges?: Changes
    }
    const client = (globalThis as { tlsync?: Client }).tlsync
    if (client === undefined) return false
    if (client.isConnectedToRoom === false) {
      if (!this.reconnecting) {
        this.reconnecting = true
        queueMicrotask(() => (this.reconnecting = false))
      }
      return true
    }
    if (this.reconnecting) return true
    const own = client.speculativeChanges
    if (own === undefined) return false
    const has = (id: string) => id in own.added || id in own.updated || id in own.removed
    const ids = [...Object.keys(changes.updated), ...Object.keys(changes.removed)]
    return ids.length > 0 && ids.every(has)
  }

  private ink_continues(changes: Changes): boolean {
    const ink = this.flow.get().ink

    if (ink === null || this.history.pendingDiff.debug().diff !== ink.diff) return false

    const record = ink.record as TLRecord
    return isEqual(changes.updated[record.id]?.[0], record)
  }
}
