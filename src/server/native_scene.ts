import type { TLSocketRoom } from '@tldraw/sync-core'
import { TLDOCUMENT_ID, type TLRecord } from '@tldraw/tlschema'
import { request_page_valid, type BoardEvent } from '../shared/whiteboard'
import type { BoardMember } from '../shared/board_member'
import { assert, AssertionError } from '../shared/assert'
import {
  native_marker_key,
  native_trail_key,
  native_trail_max,
  native_trail_write,
  type NativeMarker,
} from '../shared/native_scene'
import {
  revision_hashes,
  revision_journal_create,
  revision_journal_decode,
  revision_journal_encode,
  revision_marker,
  revision_settle,
  revision_write,
  type RevisionAction,
  type RevisionConflict,
  type RevisionEntry,
  type RevisionJournal,
  type SavedJournal,
  type RevisionMarker,
  type RevisionMinted,
  type RevisionMissing,
  type RevisionPlan,
  type RevisionWriteResult,
  revisions_retained_max,
} from './native_edit_revision'
import type { BoardFile } from './board_file'
import type { EditDefaults } from './native_edit_fill'
import { record_schema_problem } from './canvas_records'
import { record_hash, room_view_create, type SceneRecord } from './native_room_view'
import {
  controls_image_migrate, controls_project, controls_snapshot, type ControlsEdit,
} from './native_view_edit'
import type { SceneRequest, SceneStore } from './native_scene_request'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

export type NativeEdit = {
  readonly author?: BoardMember
  readonly request_id: string
  readonly base_sequence: number
  readonly request: SceneRequest
  readonly dry?: boolean
  readonly defaults?: EditDefaults
}

export type NativeOutcome =
  | {
      readonly kind: 'written' | 'replayed'
      readonly sequence: number
      readonly reverts: number | null
      readonly minted: readonly RevisionMinted[]
      readonly hashes: Readonly<Record<string, string>>
      readonly base_sequence: number
    }
  | { readonly kind: 'unchanged' | 'checked'; readonly base_sequence: number }
  | {
      readonly kind: 'refused'
      readonly conflicts: readonly RevisionConflict[]
      readonly conflicts_count: number
      readonly missing: readonly RevisionMissing[]
      readonly missing_count: number
    }
  | { readonly kind: 'already_reverted'; readonly sequence: number }
  | {
      readonly kind:
        | 'expired'
        | 'unknown'
        | 'replay_expired'
        | 'base_unknown'
        | 'request_id_reused'
        | 'not_authorized'
        | 'too_large'
        | 'diverged'
        | 'stale_history'
    }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly reason: string }

export type NativeSceneRead = {
  readonly view_controls: ControlsEdit | null
  readonly base_sequence: number
  readonly records: readonly SceneRecord[]
  readonly hashes: Readonly<Record<string, string>>
}

const journal_file = 'native.journal'
const journal_label = '-'
const scene_type_names = ['page', 'shape', 'binding']

assert(native_trail_max === revisions_retained_max, 'the trail names every retained revision')

type Room = Pick<
  TLSocketRoom<TLRecord, never>,
  'getCurrentSnapshot' | 'getRecord' | 'storage'
>

export class NativeScene {
  private copy?: Uint8Array

  private constructor(
    private readonly file: BoardFile,
    private readonly room: Room,
    private journal: RevisionJournal,
    private readonly room_save: () => void,
    private readonly disk: Disk,
  ) {}

  static create_file(disk: Disk, ids: { room_epoch: string; id_namespace: string }): void {
    assert(disk.read(journal_file) === null, 'a board becomes native only when it is new')

    const journal = revision_journal_create({ ...ids, document_clock: 0 })
    disk.write_atomic(journal_file, journal_bytes(journal))
    assert(disk.read(journal_file) !== null, 'the native journal was saved')
  }

  records_retained(): SceneRecord[] {
    assert(this.journal.entries.length <= revisions_retained_max, 'the journal is bounded')
    const records = journal_records(this.journal)
    assert(records.every((record) => typeof record.id === 'string'), 'records are named')
    return records
  }

  static open(
    file: BoardFile,
    room: Room,
    room_save: () => void,
    saved: SavedJournal,
    disk: Disk,
  ): NativeScene {
    if (saved.pending !== null) {
      const view = room_view_create(room.getCurrentSnapshot(), saved.room_epoch)
      if (!view.ok) throw new StorageError(view.reason)
      const settled = revision_settle(saved, view.view)
      if (!settled.ok) throw new StorageError(`Cannot import revisions: ${settled.problem}`)
      saved = settled.journal
    }
    const { pending, ...journal } = saved
    assert(pending === null, 'the room opens with a settled journal')
    const scene = new NativeScene(file, room, journal, room_save, disk)
    const bytes = journal_bytes(journal)
    if (file.revisions_open(journal, bytes)) scene.copy = bytes
    return scene
  }

  copy_to(disk: Disk): void {
    if (!this.copy) return
    disk.write_atomic(journal_file, this.copy)
    this.copy = undefined
  }

  get revision(): number {
    const sequence = this.journal.sequence_next - 1
    assert(Number.isSafeInteger(sequence) && sequence >= 0, 'revision is an exact edit count')
    return sequence
  }

  answer_page(event: BoardEvent, end = event.revision_answered): string | null | undefined {
    const start = event.revision_sent

    if (start === undefined || end === undefined || start >= end) return undefined

    if (event.canvas_page !== undefined) return event.canvas_page

    const entries = this.journal.entries
    assert(entries.length <= revisions_retained_max, 'the search is bounded')
    let drew = false

    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!

      if (entry.sequence <= start) break
      if (entry.sequence > end || entry.reverts !== null) continue
      if ((entry.author?.id ?? 'initial') !== (event.claim?.id ?? 'initial')) continue

      drew = true
      const page = this.edit_page(entry)

      if (page !== undefined) return page
    }

    const oldest = entries[0]?.sequence
    const all_kept = oldest !== undefined && oldest <= start + 1
    return !drew && all_kept ? null : event.page
  }

  private edit_page(entry: RevisionEntry): string | undefined {
    const created = entry.changes.find((c) => !c.before && c.after?.typeName === 'page')

    if (created && request_page_valid(created.id)) return created.id

    const seen = new Set<string>()
    for (const { after } of entry.changes) {
      if (after?.typeName !== 'shape') continue

      let parent = after.parentId
      while (typeof parent === 'string' && !seen.has(parent)) {
        if (request_page_valid(parent)) return parent

        seen.add(parent)
        const record = this.room.getRecord(parent)
        parent = record?.typeName === 'shape' ? record.parentId : undefined
      }
    }
    return undefined
  }

  scene_read(): NativeSceneRead {
    const records: SceneRecord[] = []
    let view_controls: ControlsEdit | null = null
    const hashes: Record<string, string> = {}

    for (const document of this.room.getCurrentSnapshot().documents) {
      const record = document.state as unknown as SceneRecord

      if (record.id === TLDOCUMENT_ID) {
        const image = controls_project(record)
        view_controls = image && controls_snapshot(image)
      }

      if (!scene_type_names.includes(record.typeName)) continue

      records.push(record)
      hashes[record.id] = record_hash(record)
    }

    assert(records.length === Object.keys(hashes).length, 'every record has one hash')
    return { base_sequence: this.journal.sequence_next, records, hashes, view_controls }
  }

  edit(edit: NativeEdit, authorized: () => boolean): NativeOutcome {
    assert(edit.base_sequence >= 1, 'a base sequence was validated')
    if (!authorized()) return { kind: 'not_authorized' }

    const window = replay_window(this.journal, edit)
    if (window === 'base_unknown' || window === 'replay_expired') return { kind: window }

    const action: RevisionAction = {
      kind: 'edit',
      author: edit.author,
      request_id: edit.request_id,
      request: edit.request,
      defaults: edit.defaults,
    }
    const result = this.write(action, edit.dry === true)
    assert(result.kind !== 'replayed' || window === 'retained', 'only a known request can replay')
    return outcome(result, edit.request)
  }

  revert(
    sequence: number,
    seen: number | undefined,
    authorized: () => boolean,
  ): NativeOutcome {
    assert(Number.isSafeInteger(sequence) && sequence >= 1, 'a sequence was validated')
    if (!authorized()) return { kind: 'not_authorized' }

    if (seen !== undefined && seen !== this.revision) return { kind: 'stale_history' }

    return outcome(this.write({ kind: 'revert', sequence }))
  }

  private write(action: RevisionAction, dry = false): RevisionWriteResult {
    assert(!dry || action.kind === 'edit', 'only an edit is tried dry')
    try {
      let copy: Uint8Array | undefined
      const result = revision_write({
        room: this.room, journal: this.journal, action,
        save: (journal) => {
          copy = journal_bytes(journal)
          this.file.revisions_write(journal, this.journal, copy)
        },
        annotate: (store, entry) => marker_put(store, this.journal, entry),
        ...(dry && { check: plan_fits }),
      })
      assert(!dry || result.journal === this.journal, 'a dry run leaves the journal alone')
      if (result.kind === 'written') {
        assert(copy !== undefined, 'the new revision has a settled envelope')
        this.journal = result.journal
        this.copy = copy
        try {
          this.room_save()
        } catch (error) {
          if (error instanceof AssertionError) throw error
          try {
            this.room_save()
          } catch (retry_error) {
            if (retry_error instanceof AssertionError) throw retry_error
            if (!this.revision_saved(copy)) throw retry_error
          }
        }
      }
      return result
    } catch (error) {
      if (error instanceof AssertionError) throw error
      return {
        kind: 'unavailable', room_problem: 'storage_failure', journal: this.journal,
        plan: null, sequence: null,
      }
    }
  }

  private revision_saved(copy: Uint8Array): boolean {
    assert(copy.byteLength > 0, 'a committed revision copy has bytes')
    try {
      const saved = this.disk.read(journal_file)
      return saved !== null && Buffer.compare(saved, copy) === 0
    } catch {
      return false
    }
  }
}

function replay_window(
  journal: RevisionJournal,
  edit: NativeEdit,
): 'replay_expired' | 'base_unknown' | 'retained' | 'fresh' {
  if (edit.base_sequence > journal.sequence_next) return 'base_unknown'

  if (
    journal.entries.some(
      (entry) =>
        entry.request_id === edit.request_id &&
        (entry.author?.id ?? 'initial') === (edit.author?.id ?? 'initial'),
    )
  )
    return 'retained'

  const oldest = journal.entries[0]?.sequence ?? journal.sequence_next
  assert(oldest <= journal.sequence_next, 'retained revisions are in the past')
  return edit.base_sequence < oldest ? 'replay_expired' : 'fresh'
}

function minted_replayed(entry: RevisionEntry, request: SceneRequest): RevisionMinted[] {
  const added = entry.changes.filter((change) => change.before === null)
  assert(added.length === request.adds.length, 'a replayed edit added what the request asks')

  const minted = request.adds.map((record, index) => {
    const change = added[index]
    assert(change !== undefined, 'every add has its change')
    return { placeholder: record.id, id: change.id }
  })
  assert(minted.length === request.adds.length, 'every placeholder is named')
  return minted
}

function plan_fits(plan: RevisionPlan): string | null {
  assert(plan.entry.changes.length >= 1, 'a plan writes something')
  const puts = plan.entry.changes.flatMap((change) => change.after ?? [])
  assert(puts.length <= plan.entry.changes.length, 'a change puts at most one record')

  for (const change of plan.entry.changes) {
    const record = change.after
    if (record === null || !['shape', 'binding', 'page'].includes(record.typeName)) continue
    const before = change.before === null ? undefined : change.before as unknown as TLRecord
    const problem = record_schema_problem(record as unknown as TLRecord, before)
    if (problem !== null) return problem
  }

  return null
}

function outcome(result: RevisionWriteResult, request?: SceneRequest): NativeOutcome {
  const plan = result.plan
  const base_sequence = result.journal.sequence_next

  if (result.kind === 'written') {
    assert(plan !== null && plan.kind === 'planned', 'a written revision was planned')
    assert(result.sequence === plan.plan.entry.sequence, 'the sequence is the planned one')
    const { sequence, reverts } = plan.plan.entry
    const hashes = revision_hashes(plan.plan.entry)
    return { kind: 'written', sequence, reverts, minted: plan.plan.minted, hashes, base_sequence }
  }

  if (result.kind === 'replayed') {
    const sequence = result.sequence
    assert(sequence !== null && request !== undefined, 'a replay names its edit')
    const entry = result.journal.entries.find((candidate) => candidate.sequence === sequence)
    assert(entry !== undefined, 'a replayed revision is retained')
    const minted = minted_replayed(entry, request)
    const hashes = revision_hashes(entry)
    return { kind: 'replayed', sequence, reverts: null, minted, hashes, base_sequence }
  }

  if (result.kind === 'refused') {
    assert(plan !== null && plan.kind === 'refused', 'a refusal has its conflicts')
    const { conflicts, conflicts_count, missing, missing_count } = plan
    return { kind: 'refused', conflicts, conflicts_count, missing, missing_count }
  }

  if (result.kind === 'already_reverted') {
    assert(result.sequence !== null, 'an earlier revert is named')
    return { kind: 'already_reverted', sequence: result.sequence }
  }

  if (result.kind === 'unchanged' || result.kind === 'checked') {
    return { kind: result.kind, base_sequence }
  }

  if (result.kind === 'rejected') {
    assert(result.rejected !== undefined, 'a rejected record has its reason')
    return { kind: 'rejected', reason: result.rejected }
  }

  if (result.kind === 'unavailable') return unavailable(result)

  return { kind: result.kind }
}

function unavailable(result: RevisionWriteResult): NativeOutcome {
  assert(result.kind === 'unavailable', 'only an unavailable result is described here')

  const plan = result.plan
  const problem = plan !== null && plan.kind === 'unavailable' ? plan.problem : null

  if (problem === 'request_id_reused') return { kind: 'request_id_reused' }

  if (problem === 'revision_too_large') return { kind: 'too_large' }

  return { kind: 'unavailable', reason: problem ?? result.room_problem ?? 'the room is unreadable' }
}

function marker_put(store: SceneStore<TLRecord>, journal: RevisionJournal, entry: RevisionEntry) {
  const document = store.get(TLDOCUMENT_ID)
  assert(document !== null && document.typeName === 'document', 'a board has its document')
  assert(journal.entries.every((retained) => retained.sequence < entry.sequence), 'newest last')

  const marker: NativeMarker & RevisionMarker = revision_marker(journal.room_epoch, entry)
  const trail = [...native_trail_write(journal.entries, entry)]
  const meta = { ...document.meta, [native_marker_key]: marker, [native_trail_key]: trail }
  store.put({ ...document, meta })
}

export function journal_read(disk: Disk): SavedJournal | null {
  const bytes = disk.read(journal_file)

  if (bytes === null) return null

  const decoded = envelope_decode(bytes, 'native')

  if (!decoded.ok) throw new StorageError(`native.journal is damaged: ${decoded.reason}`)

  let text: string

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
  } catch {
    throw new StorageError('native.journal is damaged: it is not UTF-8')
  }

  const journal = revision_journal_decode(text)

  if (!journal.ok) throw new StorageError(`native.journal is damaged: ${journal.reason}`)

  assert(journal.journal.entries.length <= revisions_retained_max, 'a read journal is bounded')
  return journal_migrate(journal.journal)
}

function entry_migrate(entry: RevisionEntry): RevisionEntry {
  const migrate = (record: SceneRecord | null) =>
    record === null ? null : controls_image_migrate(record)
  const changes = entry.changes.map((change) => {
    if (change.id !== TLDOCUMENT_ID) return change
    const before = migrate(change.before)
    const after = migrate(change.after)
    return before === change.before && after === change.after
      ? change : { ...change, before, after }
  })
  return changes.every((change, i) => change === entry.changes[i]) ? entry : { ...entry, changes }
}

function journal_migrate(saved: SavedJournal): SavedJournal {
  const entries = saved.entries.map(entry_migrate)
  const pending = saved.pending === null
    ? null : { entry: entry_migrate(saved.pending.entry) }
  const unchanged = entries.every((entry, i) => entry === saved.entries[i]) &&
    pending?.entry === saved.pending?.entry
  return unchanged ? saved : { ...saved, entries, pending }
}

export function journal_records(journal: RevisionJournal | SavedJournal): SceneRecord[] {
  const entries = 'pending' in journal && journal.pending
    ? [...journal.entries, journal.pending.entry] : journal.entries
  const sides = entries.flatMap((entry) => entry.changes.flatMap((c) => [c.before, c.after]))
  assert(entries.length <= revisions_retained_max + 1, 'retained revisions are bounded')
  assert(sides.length % 2 === 0, 'every change has a before and an after')
  return sides.filter((record) => record !== null)
}

function journal_bytes(journal: RevisionJournal): Uint8Array {
  const payload = new TextEncoder().encode(revision_journal_encode(journal))
  assert(payload.byteLength > 0, 'a journal is never empty')
  return envelope_encode({ kind: 'native', label: journal_label, payload })
}
