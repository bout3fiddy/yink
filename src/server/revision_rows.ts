// Revisions and their replay keys live beside the room. Keep the checksum of the
// settled envelope here too. The stamp names the last copy made for 1.13.0, which
// can lag behind these rows if the computer stops just after COMMIT.
import type { Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import type { BoardMember } from '../shared/board_member'
import { scene_operations_max } from '../shared/native_scene'
import type { RevisionEntry, RevisionJournal } from './native_edit_revision'
import type { SceneRecord } from './native_room_view'

export const revisions_retained_max = 8
export const journal_text_bytes_max = 24 * 1024 * 1024
export const journal_format = 'native_edit_revisions'
export const journal_version = 1

type ChangeJson = [string, SceneRecord | null, SceneRecord | null]

export type EntryJson = {
  author?: BoardMember
  sequence: number
  request_id: string | null
  request_hash: string | null
  reverts: number | null
  reverted_by: number | null
  write_clock: number
  changes: ChangeJson[]
}

export function entry_json(entry: RevisionEntry): EntryJson {
  const changes: ChangeJson[] = entry.changes.map((change) => [
    change.id,
    change.before,
    change.after,
  ])
  assert(changes.length === entry.changes.length, 'every change is encoded')
  assert(changes.length <= scene_operations_max, 'encoded changes are bounded')
  // The rows kept across a restart and the next mirror must use the same key order.
  const { sequence, author, request_id, request_hash, reverts, reverted_by, write_clock } = entry
  return { sequence, author, request_id, request_hash, reverts, reverted_by, write_clock, changes }
}

export const revision_schema = `
  CREATE TABLE IF NOT EXISTS revisions (
    sequence INTEGER PRIMARY KEY,
    author TEXT NOT NULL,
    request_id TEXT,
    entry TEXT NOT NULL,
    UNIQUE(author, request_id)
  );
  CREATE TABLE IF NOT EXISTS revision_meta (
    id INTEGER PRIMARY KEY CHECK(id=1),
    room_epoch TEXT NOT NULL,
    id_namespace TEXT NOT NULL,
    clock_observed INTEGER NOT NULL,
    sequence_next INTEGER NOT NULL,
    id_sequence_next INTEGER NOT NULL,
    header TEXT NOT NULL
  );
`

// A normal write appends one entry, marks its Undo target and drops at most the
// oldest entry. Import replaces all rows, even if an old build rewound the head.
export function revision_rows_write(
  db: Sqlite, journal: RevisionJournal, header: string, previous?: RevisionJournal,
): void {
  const { entries, sequence_next } = journal
  assert(entries.length <= revisions_retained_max, 'only retained entries go on disk')
  assert(header.length > 0, 'the journal has a checksum')
  if (previous) {
    const newest = entries.at(-1)
    assert(sequence_next === previous.sequence_next + 1, 'one new receipt per write')
    assert(newest?.sequence === previous.sequence_next, 'the receipt fills the next slot')
    assert(newest.write_clock === journal.clock_observed, 'the newest receipt names this push')
    assert(newest.write_clock > previous.clock_observed, 'each push advances the room')
    assert(journal.room_epoch === previous.room_epoch, 'one room owns the journal')
    assert(journal.id_namespace === previous.id_namespace, 'minted ids keep their namespace')
    assert(journal.id_sequence_next >= previous.id_sequence_next, 'minted ids never rewind')
    db.prepare('DELETE FROM revisions WHERE sequence < ?').run(entries[0]!.sequence)
  } else {
    db.exec(revision_schema)
    db.exec('DELETE FROM revisions')
  }
  const insert = db.prepare('INSERT INTO revisions VALUES(?, ?, ?, ?)')
  for (const entry of entries) {
    if (previous?.entries.includes(entry)) continue
    const text = JSON.stringify(entry_json(entry))
    if (previous && entry.sequence < previous.sequence_next) {
      const undo = entries.at(-1)!
      assert(entry.sequence === undo.reverts, 'only the Undo target changes')
      assert(entry.reverted_by === undo.sequence, 'Undo links both ways')
      db.prepare('UPDATE revisions SET entry=? WHERE sequence=?').run(text, entry.sequence)
      continue
    }
    const author = entry.author?.id ?? 'initial'
    insert.run(entry.sequence, author, entry.request_id, text)
  }
  db.prepare('INSERT OR REPLACE INTO revision_meta VALUES(1, ?, ?, ?, ?, ?, ?)').run(
    journal.room_epoch, journal.id_namespace, journal.clock_observed,
    sequence_next, journal.id_sequence_next, header,
  )
}

export function revision_rows_read(db: Sqlite): Uint8Array {
  const meta = db.prepare(`SELECT room_epoch, id_namespace, clock_observed,
    sequence_next, id_sequence_next, header FROM revision_meta WHERE id=1`).get()
  if (!meta || typeof meta.header !== 'string') throw Error('Missing revision metadata.')
  const { header, ...head } = meta
  const entries = []
  const rows = db.prepare(`SELECT sequence, author, request_id, entry
    FROM revisions ORDER BY sequence LIMIT ?`)
  let bytes = 0
  for (const row of rows.iterate(revisions_retained_max + 1)) {
    if (entries.length === revisions_retained_max || typeof row.entry !== 'string') {
      throw Error('Invalid revision rows.')
    }
    bytes += Buffer.byteLength(row.entry)
    if (bytes > journal_text_bytes_max) throw Error('Revisions exceed the journal bound.')
    const entry = JSON.parse(row.entry)
    if (entry.sequence !== row.sequence || (entry.author?.id ?? 'initial') !== row.author ||
        entry.request_id !== row.request_id) throw Error('Mismatched revision receipt.')
    entries.push(entry)
  }
  const journal = {
    format: journal_format, version: journal_version, ...head, entries, pending: null,
  }
  // Return the stored checksum so the reader can detect a missing or altered row.
  assert(entries.length <= revisions_retained_max, 'the logical journal is bounded')
  return new TextEncoder().encode(header + '\n' + JSON.stringify(journal))
}
