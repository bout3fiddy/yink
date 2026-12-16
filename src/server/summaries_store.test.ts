// The summaries Home keeps of closed boards: read back as written, and none at all from a file
// damaged, of the wrong kind, or holding a summary of another board.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BoardSummary } from './board_summary'
import { envelope_encode, disk_open } from './storage'
import { summaries_read, summaries_write } from './summaries_store'

const board = 'aaaaaaaaaa000001'
const summary: BoardSummary = {
  entries: [{
    board, seq: 3, chat: null, who: 'Rowan', text: 'Here are the meetups.',
    page: null, page_name: null, at_ms: 1_000,
  }],
  news: [[3, null]],
  touched_ms: 1_000,
  agents: [],
  asks: [],
  asked_ms: [900],
  page_names: ['Page 1'],
}

const disk_made = () => disk_open(fs.mkdtempSync(path.join(os.tmpdir(), 'summaries-')))

test('summaries are read back as they were written', () => {
  const disk = disk_made()
  expect(summaries_read(disk).size).toBe(0)
  summaries_write(disk, new Map([[board, summary]]))
  expect(summaries_read(disk)).toEqual(new Map([[board, summary]]))
  summaries_write(disk, new Map())
  expect(summaries_read(disk).size).toBe(0)
})

test('a damaged file, or a summary under another board, is no summary', () => {
  const disk = disk_made()
  disk.write_atomic('summaries.state', new TextEncoder().encode('not an envelope'))
  expect(summaries_read(disk).size).toBe(0)

  const elsewhere = { version: 1, boards: { aaaaaaaaaa000002: summary, [board]: summary } }
  const payload = new TextEncoder().encode(JSON.stringify(elsewhere))
  disk.write_atomic('summaries.state', envelope_encode({ kind: 'summaries', label: '-', payload }))
  expect([...summaries_read(disk).keys()]).toEqual([board])

  const broken = { version: 1, boards: { [board]: { ...summary, touched_ms: -1 } } }
  const bad = new TextEncoder().encode(JSON.stringify(broken))
  const sealed = envelope_encode({ kind: 'summaries', label: '-', payload: bad })
  disk.write_atomic('summaries.state', sealed)
  expect(summaries_read(disk).size).toBe(0)
})
