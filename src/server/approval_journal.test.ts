import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BoardEvent } from '../shared/whiteboard'
import { journal_open } from './approval_journal'
import { BoardEvents, approval_digest } from './board_events'
import { disk_open, envelope_encode, session_storage } from './storage'

test('first approval migrates a checked journal and a failed SQL write keeps its receipt', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-'))
  try {
    const file = path.join(directory, 'events.state')
    const disk = disk_open(directory)
    const journal = BoardEvents.open(disk)
    const key = '00000000-0000-7000-8000-000000000001'
    const prior = journal.say(key, 'Before migration', 1)
    const event_id = crypto.randomUUID()
    const draft = crypto.randomUUID()
    const request_id = '00000000-0000-7000-8000-000000000002'
    const hash = 'a'.repeat(16)
    const queue = (id: string, retry: string) => journal.queue(
      'sketch_notify', hash, 2, id,
      { text: 'Paint', guest_name: 'Guest', request_id: retry, include_sketch: false },
      { revision_sent: 0, approval: { draft, digest: approval_digest(hash, undefined) } },
    )
    expect(queue(event_id, request_id)).toMatchObject({ id: event_id, request_id })
    expect(fs.readFileSync(file).subarray(0, 15).toString()).toBe('SQLite format 3')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const committed = disk.read('events.state')!
    expect(() => queue(crypto.randomUUID(), '00000000-0000-7000-8000-000000000003')).toThrow()
    expect(disk.read('events.state')).toEqual(committed)
    const reopened = BoardEvents.open(disk_open(directory))
    expect(reopened.say(key, 'Before migration', 5)).toEqual(prior)
    expect(reopened.approval(draft, hash, undefined)).toEqual({ event_id, request_id })
    expect(reopened.say('00000000-0000-7000-8000-000000000004', 'After', 6)).toBeTruthy()
    expect(BoardEvents.open(disk).chat().events).toHaveLength(1)
    session_storage(directory).disk_remove('default')
    expect(fs.readdirSync(directory)).toEqual([])
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('rotating a full journal moves existing keys without conflicting with themselves', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-rotate-'))
  try {
    const disk = disk_open(root)
    const saved = Array.from({ length: 65 }, (_, i): BoardEvent => ({
      id: i.toString(16).padStart(36, '0'), kind: 'sketch_notify', state: 'updated',
      created_at_ms: i, sketch_hash: 'a'.repeat(16), text: 'Paint', message: 'Painted',
      request_id: `00000000-0000-7000-8000-${i.toString(16).padStart(12, '0')}`,
      approval: { draft: crypto.randomUUID(), digest: 'c'.repeat(64) }, guest_name: 'Guest',
    }))
    for (const events of [saved.slice(0, 64), saved.slice(1)]) {
      const payload = new TextEncoder().encode(JSON.stringify({
        events, retired_through_ms: 0, answers_count: 0, changes_count: 64,
      }))
      const bytes = envelope_encode({ kind: 'events', label: '-', payload })
      disk.write_atomic('events.state', bytes, true)
      expect(disk.read('events.state')).toEqual(bytes)
    }
    expect(BoardEvents.open(disk).chat().events).toEqual(saved.slice(1))
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('Bun and a bundled Node reader can alternate transactions on the same board', async () => {
  const node = Bun.which('node')
  if (!node) return
  const support = Bun.spawnSync([node, '-e', "require('node:sqlite')"])
  if (support.exitCode !== 0) return

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-node-'))
  try {
    const disk = disk_open(root)
    const payload = new TextEncoder().encode(JSON.stringify({
      events: [], retired_through_ms: 0, answers_count: 0, changes_count: 1,
    }))
    const bytes = envelope_encode({ kind: 'events', label: '-', payload })
    disk.write_atomic('events.state', bytes, true)
    const source = path.join(root, 'read.ts')
    const key = '00000000-0000-7000-8000-000000000001'
    fs.writeFileSync(source, `
      import { BoardEvents } from '${import.meta.dir}/board_events'
      import { disk_open } from '${import.meta.dir}/storage'
      const journal = BoardEvents.open(disk_open(process.argv[2]))
      journal.say('${key}', 'A note from Node', 4)
    `)
    const built = await Bun.build({ entrypoints: [source], target: 'node' })
    expect(built.success).toBe(true)
    const script = path.join(root, 'read.mjs')
    await Bun.write(script, built.outputs[0]!)
    const run = Bun.spawnSync([node, script, root])
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    expect(BoardEvents.open(disk).chat().messages[0]?.text).toBe('A note from Node')
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('an event journal swapped to a link as it opens is refused', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-swap-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-swap-out-'))
  try {
    const own = envelope_encode({ kind: 'events', label: '-',
      payload: new TextEncoder().encode(JSON.stringify({ events: [{ id: 'own' }] })) })
    const foreign = envelope_encode({ kind: 'events', label: '-',
      payload: new TextEncoder().encode(JSON.stringify({
        events: [{ id: 'outside-secret' }], retired_through_ms: 0, answers_count: 0,
        changes_count: 1 })) })
    disk_open(outside).write_atomic('events.state', foreign, true)
    const file = path.join(root, 'events.state')
    const away = path.join(root, 'events.state.away')
    const secret = path.join(outside, 'events.state')
    fs.writeFileSync(file, own)
    const real = fs.openSync
    let swapped = false
    const swap = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
      if (!swapped && args[0] === file && args[1] === 'r') {
        swapped = true
        fs.renameSync(file, away)
        fs.symlinkSync(secret, file)
      }
      return (real as (...a: unknown[]) => number)(...args)
    }) as typeof fs.openSync)
    let words = ''
    let refused = false
    try {
      const got = disk_open(root).read('events.state')
      words = got === null ? '' : new TextDecoder().decode(got)
    } catch { refused = true } finally { swap.mockRestore() }
    expect(swapped).toBe(true)
    expect(refused || !words.includes('outside-secret')).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a database is created, written and opened again beside its own journal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-open-'))
  const file = path.join(root, 'canvas.sqlite')
  try {
    const made = journal_open(file, true)
    made.exec('CREATE TABLE kept(word TEXT); BEGIN IMMEDIATE')
    made.exec("INSERT INTO kept VALUES('moss')")
    expect(fs.existsSync(`${file}-journal`)).toBe(true)
    made.exec('COMMIT')
    made.close()
    const again = journal_open(file)
    expect(again.prepare('SELECT word FROM kept').get()?.word).toBe('moss')
    again.close()
    expect(fs.readdirSync(root)).toEqual(['canvas.sqlite'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a database swapped for another between its check and its opening is refused', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-late-'))
  const file = path.join(root, 'canvas.sqlite')
  const other = path.join(root, 'other.sqlite')
  try {
    for (const one of [file, other]) journal_open(one, true).close()
    const real = fs.openSync
    let swapped = false
    const swap = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
      const fd = (real as (...a: unknown[]) => number)(...args)
      if (!swapped && args[0] === file) {
        swapped = true
        fs.renameSync(file, `${file}.away`)
        fs.symlinkSync(other, file)
      }
      return fd
    }) as typeof fs.openSync)
    try {
      expect(() => journal_open(file)).toThrow('Invalid SQLite file.')
    } finally { swap.mockRestore() }
    expect(swapped).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
