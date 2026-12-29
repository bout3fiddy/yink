import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID, type IndexKey,
} from 'tldraw'
import { Board } from './board'
import { disk_open, envelope_encode } from './storage'
import { VirtualTime } from '../simulation/virtual_time'
import { revision_journal_create, revision_journal_encode } from './native_edit_revision'
import { views_controls_read } from '../client/native_views'

const dirs: string[] = []
const boards: Board[] = []

afterEach(() => {
  for (const board of boards.splice(0)) board.destroy()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('a board saved by 1.13.0 with a now-rejected control label keeps its controls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-view-'))
  dirs.push(dir)
  const time = new VirtualTime()
  Board.initialize_native(disk_open(dir), '0000000000000001', '0000000000000002')
  const page = PageRecordType.create({
    id: PageRecordType.createId('saved'), name: 'Scene', index: 'a2' as IndexKey,
  })
  const controls = [{
    id: 'season', kind: 'choice' as const, label: 'Sea\u202eson',
    options: [{ value: 'summer', label: 'Summer' }, { value: 'winter', label: 'Winter' }],
  }]
  const document = {
    ...DocumentRecordType.create({ id: TLDOCUMENT_ID }), meta: { view_controls: controls },
  }
  const snapshot = {
    clock: 1, documentClock: 1, tombstones: {}, tombstoneHistoryStartsAtClock: 1,
    schema: createTLSchema().serialize(),
    documents: [{ state: document, lastChangedClock: 1 }, { state: page, lastChangedClock: 0 }],
  }
  const disk = disk_open(dir)
  const bytes = (kind: 'board' | 'native', value: unknown) => envelope_encode({
    kind, label: '-',
    payload: new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
  })
  disk.write_atomic('board.snapshot', bytes('board', snapshot))
  const journal = {
    ...revision_journal_create({
      room_epoch: '0000000000000001', id_namespace: '0000000000000002', document_clock: 0,
    }),
    clock_observed: 1, sequence_next: 2,
    entries: [{
      sequence: 1, request_id: 'old-label-0001', request_hash: 'a'.repeat(64),
      reverts: null, reverted_by: null, write_clock: 1,
      changes: [{
        id: TLDOCUMENT_ID,
        before: { id: TLDOCUMENT_ID, typeName: 'view_controls' },
        after: { id: TLDOCUMENT_ID, typeName: 'view_controls', controls },
      }],
    }],
  }
  disk.write_atomic('native.journal', bytes('native', revision_journal_encode(journal)))
  const board = Board.open({ time, disk: disk_open(dir) })
  boards.push(board)
  expect(views_controls_read(board.native_document_meta())?.map((c) => c.label)).toEqual(['Season'])
  expect(board.native.scene_read().view_controls?.controls.map((c) => c.label)).toEqual(['Season'])
  expect(board.native.revert(1, undefined, () => true).kind).toBe('written')
  expect(views_controls_read(board.native_document_meta())).toBeNull()
})
