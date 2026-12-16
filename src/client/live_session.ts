// The board keeps only the source and optional example data. The document, its form
// values, and the decision to play it belong to one device and one revision.
import { atom, type Editor, type TLGeoShape, type TLShapeId } from 'tldraw'
import { scene_record_bytes_max } from '../shared/constants'
import { shape_is_guest } from '../shared/multiplayer'
import { contacts_listen } from './contacts'
import { live_source_bytes_max, live_data_bytes_max } from './live_frame'

export type Source = {
  name: string
  source: string
  data?: Record<string, string | number | boolean>
}
export const live_count_max = 4
const bytes = new TextEncoder()

export function source_fits(source: string) {
  if (source.length > live_source_bytes_max) return false
  if (bytes.encode(source).length > live_source_bytes_max) return false
  // Leave room for escaped control characters, metadata and local data in a scene record.
  return bytes.encode(JSON.stringify(source)).length <= scene_record_bytes_max - 24 * 1024
}

export function read_source(value: unknown): Source | null {
  if (!value || typeof value !== 'object') return null
  const { name, source, data } = value as Source
  if (typeof name !== 'string' || name.length > 120 || !/\.[jt]sx?$/i.test(name)) return null
  if (/[\/\\\p{Cc}\p{Cf}]/u.test(name)) return null
  if (typeof source !== 'string' || !source_fits(source)) return null
  if (data !== undefined) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    if (Object.values(data).some(v => !['boolean', 'string', 'number'].includes(typeof v))) {
      return null
    }
    if (bytes.encode(JSON.stringify(data)).length > live_data_bytes_max) return null
  }
  return value as Source
}

export type Run = { file: Source; generation: number }
type Input = { id: TLShapeId; mode: 'code' | 'view' }
type Session = { focus: Input | null; runs: ReadonlyMap<TLShapeId, Run> }

export class LiveSession {
  readonly state = atom<Session>('live components', { focus: null, runs: new Map() })
  private issued = 0

  focus(focus: Input | null) {
    const current = this.state.get()
    if (focus?.mode === 'view' && !current.runs.has(focus.id)) return
    if (focus !== current.focus) this.state.set({ ...current, focus })
  }

  play(id: TLShapeId, file: Source): boolean {
    const runs = new Map(this.state.get().runs)
    if (!runs.has(id) && runs.size >= live_count_max) return false
    runs.set(id, { file, generation: ++this.issued })
    this.state.set({ runs, focus: { id, mode: 'view' } })
    return true
  }

  owns(id: TLShapeId, run: Run) {
    return this.state.get().runs.get(id) === run
  }

  stop(id: TLShapeId, expected?: Run) {
    const { runs, focus } = this.state.get()
    if (expected && !this.owns(id, expected)) return
    if (!runs.has(id) && id !== focus?.id) return
    const next = new Map(runs)
    next.delete(id)
    this.state.set({ runs: next, focus: id === focus?.id ? null : focus })
  }

  clear() {
    this.state.set({ runs: new Map(), focus: null })
  }

  // Runs end at the edit itself. Waiting for render could miss a quick delete and Undo.
  listen(editor: Editor) {
    const effects = editor.sideEffects
    const page = effects.registerAfterChangeHandler('instance', (a, b) => {
      if (a.currentPageId !== b.currentPageId) this.clear()
    })
    const remove = effects.registerAfterDeleteHandler('shape', s => this.stop(s.id))
    const change = effects.registerAfterChangeHandler('shape', (a, b) => {
      const current = this.state.get()
      if (b.parentId !== a.parentId || b.isLocked || shape_is_guest(b)) this.stop(b.id)
      else if (current.runs.has(b.id) && !same_file(current.runs.get(b.id)!.file, b.meta.live)) {
        this.stop(b.id)
      }
    })
    const touch = contacts_listen({
      began: ({ target }) => {
        if (target instanceof Element && target.closest('[data-live-control]')) return
        this.focus(null)
      },
    })
    return () => {
      touch()
      remove()
      change()
      page()
      this.clear()
    }
  }
}

export function same_file(file: Source, other: unknown) {
  if (file === other) return true
  const now = read_source(other)
  return now !== null && now.name === file.name && now.source === file.source &&
    JSON.stringify(now.data) === JSON.stringify(file.data)
}

// Check the revision again after a file picker, text input or a deferred callback.
export function current_file(editor: Editor, id: TLShapeId, file: Source): TLGeoShape | null {
  const shape = editor.getShape(id)
  if (shape?.type !== 'geo' || shape_is_guest(shape) || editor.isShapeOrAncestorLocked(shape)) {
    return null
  }
  if (!editor.isShapeInPage(shape) || editor.isShapeHidden(shape)) return null
  return same_file(file, shape.meta.live) ? shape : null
}
