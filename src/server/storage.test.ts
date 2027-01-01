import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { document_hash } from '../shared/document_hash'
import type { BoardEvent } from '../shared/whiteboard'
import { board_file_name } from './board_file'
import { BoardEvents } from './board_events'
import { disk_open, envelope_decode, envelope_encode, event_journal_bytes_max } from './storage'
import { previews_bytes_max, session_storage } from './storage'

const payload = new TextEncoder().encode('{"documents":[]}')
const encoded = envelope_encode({ kind: 'board', label: '-', payload })

test('an envelope decodes to what was encoded', () => {
  const decoded = envelope_decode(encoded, 'board')
  expect(decoded.ok).toBe(true)
  if (decoded.ok) {
    expect(decoded.envelope.label).toBe('-')
    expect([...decoded.envelope.payload]).toEqual([...payload])
  }
})

test('an empty payload is a valid envelope', () => {
  const empty = envelope_encode({ kind: 'image', label: 'abc', payload: new Uint8Array(0) })
  expect(envelope_decode(empty, 'image').ok).toBe(true)
})

test('every single flipped bit is detected', () => {
  for (let index = 0; index < encoded.byteLength; index += 1) {
    for (let bit = 0; bit < 8; bit += 1) {
      const damaged = encoded.slice()
      damaged[index] = (damaged[index] as number) ^ (1 << bit)
      expect(envelope_decode(damaged, 'board').ok).toBe(false)
    }
  }
})

test('every truncation is detected', () => {
  for (let size = 0; size < encoded.byteLength; size += 1) {
    expect(envelope_decode(encoded.subarray(0, size), 'board').ok).toBe(false)
  }
})

test('trailing bytes are detected', () => {
  const padded = new Uint8Array([...encoded, 0])
  expect(envelope_decode(padded, 'board')).toEqual({
    ok: false, reason: 'payload is truncated or padded',
  })
})

test('a file of the wrong kind is refused', () => {
  expect(envelope_decode(encoded, 'image')).toEqual({ ok: false, reason: 'expected a image file' })
})

test('garbage is refused without throwing', () => {
  expect(envelope_decode(new Uint8Array(0), 'board').ok).toBe(false)
  expect(envelope_decode(new Uint8Array(1000).fill(0x41), 'board').ok).toBe(false)
})

test('session cleanup never follows directory links or recursively removes unknown files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-cleanup-'))
  try {
    const storage = session_storage(root)
    const id = '1111111111111111'
    const parent = path.join(root, 'sessions')
    const directory = path.join(parent, id)
    const original = path.join(root, 'board.snapshot')
    fs.writeFileSync(original, 'default ink')
    fs.symlinkSync(root, parent)
    expect(() => storage.disk_remove(id)).toThrow('Unsafe board directory')
    fs.unlinkSync(parent)
    fs.mkdirSync(parent)
    fs.symlinkSync(root, directory)
    expect(() => storage.disk_remove(id)).toThrow('Unsafe board directory')
    fs.unlinkSync(directory)
    expect(() => storage.disk_board('default')).toThrow()
    expect(() => storage.disk_remove('../')).toThrow()
    storage.disk_board(id).write_atomic('cleaned.state', encoded)
    fs.symlinkSync(original, path.join(directory, 'board.snapshot'))
    for (const suffix of ['', '.tmp']) {
      fs.symlinkSync(original, path.join(directory, 'pages.cache' + suffix))
    }
    expect(() => storage.disk_board(id).read('pages.cache')).toThrow('Invalid pages.cache')
    const unrelated = path.join(directory, 'other')
    fs.mkdirSync(unrelated)
    fs.writeFileSync(path.join(unrelated, 'board.snapshot'), 'not board data')
    storage.disk_remove(id)
    storage.disk_remove(id)
    expect(fs.readdirSync(directory)).toEqual(['other'])
    expect(fs.readFileSync(original, 'utf8')).toBe('default ink')
    expect(fs.readFileSync(path.join(unrelated, 'board.snapshot'), 'utf8')).toBe('not board data')
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('legacy board reads refuse file links without changing ordinary reads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-legacy-read-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'board-legacy-outside-'))
  try {
    const disk = disk_open(root)
    const secret = path.join(outside, 'secret')
    fs.writeFileSync(secret, 'outside board data')
    for (const name of [
      'drawing.image',
      'drawing.frame',
      'cleaned.state',
      'ideas.state',
      'interpretation.archive',
      'ideas.archive',
      'canvas.archive',
      'agent_canvas.archive',
      'takeover.key',
    ] as const) {
      const file = path.join(root, name)
      fs.symlinkSync(secret, file)
      expect(() => disk.read(name)).toThrow()
      fs.unlinkSync(file)
      expect(disk.read(name)).toBeNull()
      const bytes = new TextEncoder().encode(name)
      fs.writeFileSync(file, bytes)
      expect(disk.read(name)).toEqual(bytes)
      fs.unlinkSync(file)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a full journal with selected shapes and replies reopens on the real disk', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-chat-'))

  try {
    const disk = disk_open(directory)
    const shapes = [{ id: 'shape:note', typeName: 'shape', words: 'a'.repeat(11000) }]
    const hash = document_hash(shapes)
    const text = '📝'.repeat(3900)
    const events = Array.from({ length: 64 }, (_, n): BoardEvent => ({
      id: n.toString(16).padStart(36, '0'), kind: 'sketch_notify', state: 'updated',
      created_at_ms: n, include_sketch: false, sketch_hash: hash, text, message: text,
      request_id: `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
      selection: { session: 'default', ids: ['shape:note'], hash }, selected_shapes: shapes,
    }))
    const payload = new TextEncoder().encode(JSON.stringify({ events, retired_through_ms: -1 }))
    expect(payload.length).toBeGreaterThan(2 * 1024 * 1024)
    disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
    const board = BoardEvents.open(disk)
    expect(board.chat().events).toEqual(events)
    const key = '00000000-0000-7000-8000-000000000000'
    const receipt = board.say(key, text, 0)
    const reopened = BoardEvents.open(disk)
    expect(reopened.say(key, text, 1)).toEqual(receipt)
    expect(reopened.chat().events).toEqual(events)

    fs.truncateSync(path.join(directory, 'events.state'), event_journal_bytes_max + 1)
    expect(() => BoardEvents.open(disk)).toThrow('Invalid events.state file.')
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('the real disk replaces a file whole and leaves no temporary file behind', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-disk-'))
  try {
    const disk = disk_open(directory)
    expect(disk.read('board.snapshot')).toBeNull()

    disk.write_atomic('board.snapshot', new Uint8Array([1, 2, 3]))
    disk.write_atomic('board.snapshot', new Uint8Array([4, 5]))
    expect([...(disk.read('board.snapshot') as Uint8Array)]).toEqual([4, 5])
    expect(fs.readdirSync(directory)).toEqual(['board.snapshot'])
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('saved previews are bounded before reading even on the real disk', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-previews-'))
  try {
    const disk = disk_open(root)
    const payload = new Uint8Array(previews_bytes_max)
    const bytes = envelope_encode({ kind: 'previews', label: '1', payload })
    disk.write_atomic('pages.cache', bytes)
    expect(disk.read('pages.cache')?.length).toBe(bytes.length)
    fs.truncateSync(path.join(root, 'pages.cache'), previews_bytes_max + 257)
    expect(() => disk.read('pages.cache')).toThrow('Invalid pages.cache')
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('deleting a board removes a rollback journal an interrupted write left', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-board-journal-'))
  try {
    const journal = path.join(root, `${board_file_name}-journal`)
    fs.writeFileSync(journal, 'left by an interrupted write')
    const sessions = session_storage(root)
    sessions.disk_remove('default')
    expect(fs.existsSync(journal)).toBe(false)
    expect(sessions.root_unused()).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a file that cannot be written reports a storage failure and keeps the old file', async () => {
  const { spyOn } = await import('bun:test')
  const { StorageError } = await import('./storage')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-full-disk-'))
  const write = spyOn(fs, 'writeFileSync')
  try {
    const disk = disk_open(directory)
    const file = path.join(directory, 'workflows.state')
    disk.write_atomic('workflows.state', new Uint8Array([1, 2, 3]))
    write.mockImplementationOnce(() => {
      throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' })
    })

    let failure: unknown
    try {
      disk.write_atomic('workflows.state', new Uint8Array([4, 5]))
    } catch (error) {
      failure = error
    }

    expect(failure).toBeInstanceOf(StorageError)
    expect([...(disk.read('workflows.state') as Uint8Array)]).toEqual([1, 2, 3])
    expect(fs.existsSync(file + '.tmp')).toBe(false)

    disk.write_atomic('workflows.state', new Uint8Array([4, 5]))
    expect([...(disk.read('workflows.state') as Uint8Array)]).toEqual([4, 5])
  } finally {
    write.mockRestore()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('unlisted session folders left by a cut short create are removed on cleanup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-unlisted-sessions-'))
  try {
    const sessions = session_storage(root)
    const id = '1111111111111111'
    const directory = path.join(root, 'sessions', id)
    sessions.disk_board(id).write_atomic('board.snapshot', encoded)
    sessions.disk_unlisted_remove?.(new Set(['default']))
    expect(fs.existsSync(directory)).toBe(false)

    const kept = '2222222222222222'
    const kept_directory = path.join(root, 'sessions', kept)
    sessions.disk_board(kept).write_atomic('board.snapshot', encoded)
    fs.mkdirSync(path.join(kept_directory, 'other'))
    sessions.disk_unlisted_remove?.(new Set(['default']))
    expect(fs.existsSync(path.join(kept_directory, 'board.snapshot'))).toBe(false)
    expect(fs.readdirSync(kept_directory)).toEqual(['other'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed text replacement keeps the previous file whole', async () => {
  const { spyOn } = await import('bun:test')
  const { blob_files } = await import('./storage')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-text-atomic-'))
  const file = path.join(directory, 'notes.jsonl')
  const before = '{"sha256":"aaa"}\n'
  fs.writeFileSync(file, before)
  const write = spyOn(fs.promises, 'writeFile').mockImplementationOnce(((
    target: string,
  ) => {
    fs.writeFileSync(String(target), '{"t":')
    return Promise.reject(new Error('power cut'))
  }) as typeof fs.promises.writeFile)
  try {
    let failure: unknown
    try {
      await blob_files.write_text_async(file, '{"sha256":"bbb"}\n')
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(Error)
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  } finally {
    write.mockRestore()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('deleting a board keeps outside media when a media folder is swapped', async () => {
  const { spyOn } = await import('bun:test')
  for (const folder of ['pictures', 'videos']) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-media-swap-')))
    const id = '1111111111111111'
    const directory = path.join(root, 'sessions', id)
    const media = path.join(directory, folder)
    const outside = path.join(root, 'outside')
    fs.mkdirSync(media, { recursive: true, mode: 0o700 })
    fs.mkdirSync(outside, { mode: 0o700 })
    const victim = path.join(outside, 'a'.repeat(64))
    fs.writeFileSync(victim, 'outside media\n')
    const listed = fs.readdirSync
    let swapped = false
    const swap = spyOn(fs, 'readdirSync').mockImplementation(((...args: unknown[]) => {
      if (!swapped) {
        swapped = true
        fs.renameSync(media, path.join(root, `${folder} away`))
        fs.symlinkSync(outside, media)
      }
      return (listed as (...values: unknown[]) => unknown)(...args)
    }) as typeof fs.readdirSync)
    try {
      expect(() => session_storage(root).disk_remove(id)).toThrow()
      expect(swapped).toBe(true)
      expect(fs.existsSync(victim)).toBe(true)
    } finally {
      swap.mockRestore()
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-link-root-')))
  try {
    const real = path.join(base, 'real')
    fs.mkdirSync(real, { mode: 0o700 })
    const root = path.join(base, 'data')
    fs.symlinkSync(real, root)
    fs.mkdirSync(path.join(real, 'pictures'), { mode: 0o700 })
    fs.mkdirSync(path.join(real, 'videos'), { mode: 0o700 })
    const picture = path.join(real, 'pictures', 'a'.repeat(64))
    fs.writeFileSync(picture, 'board media')
    let failure: unknown
    try {
      session_storage(root).disk_remove('default')
    } catch (error) {
      failure = error
    }
    expect(failure).toBeUndefined()
    expect(fs.existsSync(picture)).toBe(false)
    expect(fs.existsSync(path.join(real, 'videos'))).toBe(false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('a state file swapped for a link between its check and its read is refused', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-swap-read-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'board-swap-outside-'))
  try {
    const disk = disk_open(root)
    const own = new TextEncoder().encode('the board owns these words\n')
    const file = path.join(root, 'workflows.state')
    const away = path.join(root, 'workflows.state.away')
    const secret = path.join(outside, 'secret')
    fs.writeFileSync(file, own)
    fs.writeFileSync(secret, 'nobody else reads this\n')
    const lstat = fs.lstatSync
    let swapped = false
    const swap = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const stat = (lstat as (...values: unknown[]) => fs.Stats | undefined)(...args)
      if (args[0] === file && !swapped) {
        swapped = true
        fs.renameSync(file, away)
        fs.symlinkSync(secret, file)
      }
      return stat
    }) as typeof fs.lstatSync)
    try {
      expect(() => disk.read('workflows.state')).toThrow()
    } finally {
      swap.mockRestore()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('an unreadable profile mirror keeps the owner name', async () => {
  const { spyOn } = await import('bun:test')
  const { HomeFile } = await import('./home_file')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-profile-read-failure-'))
  const data = path.join(root, 'data')
  const home = path.join(root, 'home')
  fs.mkdirSync(data, { mode: 0o700 })
  fs.mkdirSync(home, { mode: 0o700 })
  const profile = path.join(home, 'profile.json')
  fs.writeFileSync(profile, `${JSON.stringify({ name: 'Maya Lin' })}\n`, { mode: 0o600 })
  const seeded = HomeFile.open(data, { home })
  expect(seeded.setting_get('profile_name')).toBe('Maya Lin')
  seeded.close()
  const original_open = fs.openSync
  const original_read_file = fs.readFileSync
  const original_read = fs.readSync
  let profile_fd: number | null = null
  const open = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
    const fd = (original_open as (...values: unknown[]) => number)(...args)
    if (String(args[0]) === profile) profile_fd = fd
    return fd
  }) as typeof fs.openSync)
  const read_file = spyOn(fs, 'readFileSync').mockImplementation(((...args: unknown[]) => {
    if (String(args[0]) === profile) {
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return (original_read_file as (...values: unknown[]) => unknown)(...args)
  }) as typeof fs.readFileSync)
  const read = spyOn(fs, 'readSync').mockImplementation(((...args: unknown[]) => {
    if (profile_fd !== null && args[0] === profile_fd) {
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return (original_read as (...values: unknown[]) => number)(...args)
  }) as typeof fs.readSync)
  try {
    let kept: string | null | 'refused'
    try {
      const reopened = HomeFile.open(data, { home })
      kept = reopened.setting_get('profile_name')
      reopened.close()
    } catch {
      kept = 'refused'
    }
    expect(kept).not.toBeNull()
    expect(kept === 'refused' || kept === 'Maya Lin').toBe(true)
  } finally {
    read.mockRestore()
    read_file.mockRestore()
    open.mockRestore()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a home mirror swapped to a link before reading is refused', async () => {
  const { spyOn } = await import('bun:test')
  const { mirror_read } = await import('./storage')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-mirror-swap-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'home-mirror-outside-'))
  try {
    const file = path.join(home, 'devices.registry')
    const away = path.join(home, 'devices.registry.away')
    const secret = path.join(outside, 'secret')
    fs.writeFileSync(file, '{"devices":[]}\n')
    fs.writeFileSync(secret, 'outside private words\n')
    const lstat = fs.lstatSync
    let swapped = false
    const swap = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const stat = (lstat as (...values: unknown[]) => fs.Stats | undefined)(...args)
      if (args[0] === file && !swapped) {
        swapped = true
        fs.renameSync(file, away)
        fs.symlinkSync(secret, file)
      }
      return stat
    }) as typeof fs.lstatSync)
    try {
      let got: Uint8Array | null = null
      let refused = false
      try {
        got = mirror_read(home, 'devices.registry')
      } catch {
        refused = true
      }
      expect(swapped).toBe(true)
      expect(refused || got === null).toBe(true)
      const whole = mirror_read(home, 'agents.state')
      expect(whole).toBeNull()
      fs.writeFileSync(path.join(home, 'agents.state'), '{"started":1}\n')
      const kept = mirror_read(home, 'agents.state')
      expect(kept === null ? '' : Buffer.from(kept).toString()).toBe('{"started":1}\n')
    } finally {
      swap.mockRestore()
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a failed video renewal does not restore a released video', async () => {
  const { spyOn } = await import('bun:test')
  const { createHash } = await import('node:crypto')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { BoardRegistry } = await import('./board_registry')
  const { video_put_route } = await import('./http_video')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-release-keep-')))
  const time = new VirtualTime()
  const storage = session_storage(root)
  let next_id = 0
  const env = {
    time,
    disk: disk_open(root),
    disk_board: (id: string) => storage.disk_board(id),
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
  const hash = createHash('sha256').update(bytes).digest('hex')
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let mirror = ''
  const link = fs.promises.link.bind(fs.promises)
  const fault = spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
    if (String(from) === mirror) {
      entered.resolve()
      await resume.promise
    }
    return link(from, to)
  })
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    mirror = path.join(root, 'sessions', session, 'videos', hash)
    const disk = storage.disk_board(session)
    const first = await disk.video_upload(time.now_ms() - 1000)
    await first.write(bytes)
    await first.keep(hash, time.now_ms() - 1000)
    const board = registry.board(session)
    if (board.kind !== 'board') throw new Error(board.kind)
    const event = board.board.queue_event(null, {
      include_sketch: false,
      request_id: '00000000-0000-7100-8000-000000000001',
      video: { session, type: 'video/webm', bytes: bytes.length, sha256: hash },
    })
    if (typeof event === 'string') throw new Error(event)
    const request = new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/webm', 'content-length': String(bytes.length) },
      body: bytes,
    })
    const current = () => registry.members(session).length > 0
    const answer = video_put_route(request, registry, session, current)
    await entered.promise
    expect(board.board.event_stop(event.id)).toMatchObject({ stopped: true })
    resume.resolve()
    await answer.catch(() => null)
    expect(board.board.videos.bytes_kept()).toBe(0)
  } finally {
    resume.resolve()
    fault.mockRestore()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('crash working copies are retired when storage and the home folder open', async () => {
  const { HomeFile } = await import('./home_file')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-stale-copy-')))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-stale-home-'))
  try {
    const board = path.join(root, 'board.snapshot.tmp')
    const ways = path.join(root, 'ways_open.json.tmp')
    const profile = path.join(home, 'profile.json.tmp')
    fs.writeFileSync(board, 'partial board', { mode: 0o600 })
    fs.writeFileSync(ways, 'partial mapping', { mode: 0o600 })
    fs.writeFileSync(profile, 'partial name', { mode: 0o600 })
    const keep = path.join(root, 'notes.still-here')
    fs.writeFileSync(keep, 'untouched', { mode: 0o600 })

    disk_open(root)
    expect(fs.existsSync(board)).toBe(false)
    expect(fs.existsSync(ways)).toBe(false)

    let name: string | null | 'refused' = null
    try {
      const opened = HomeFile.open(root, { home })
      name = opened.setting_get('profile_name')
      opened.close()
    } catch {
      name = 'refused'
    }
    expect(name).toBeNull()
    expect(fs.existsSync(profile)).toBe(false)
    expect(fs.readFileSync(keep, 'utf8')).toBe('untouched')

    const linked = path.join(home, 'link')
    fs.symlinkSync(path.join(home, 'gone'), linked)
    let linked_name: string | null | 'refused' = null
    try {
      const opened = HomeFile.open(root, { home: linked })
      linked_name = opened.setting_get('profile_name')
      opened.close()
    } catch {
      linked_name = 'refused'
    }
    expect(linked_name).toBeNull()

    const blocker = path.join(root, 'workflows.state.tmp')
    fs.mkdirSync(blocker)
    disk_open(root)
    expect(fs.existsSync(blocker)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('storage opens even when a directory sync fails after retiring working copies', async () => {
  const { spyOn } = await import('bun:test')
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-retire-sync-')))
  try {
    const stale = path.join(directory, 'board.snapshot.tmp')
    fs.writeFileSync(stale, 'partial board', { mode: 0o600 })
    const sync = fs.fsyncSync.bind(fs)
    const failing = spyOn(fs, 'fsyncSync').mockImplementation((fd: number, ...rest: unknown[]) => {
      if (fs.fstatSync(fd).isDirectory()) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      return (sync as (fd: number, ...rest: unknown[]) => number)(fd, ...rest)
    })
    try {
      expect(() => disk_open(directory)).not.toThrow()
    } finally {
      failing.mockRestore()
    }
    expect(fs.existsSync(stale)).toBe(false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a board state file linked outside between check and read is refused', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-state-swap-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'board-state-outswap-'))
  try {
    const disk = disk_open(root)
    const file = path.join(root, 'multiplayer.state')
    const away = path.join(root, 'multiplayer.state.away')
    const secret = path.join(outside, 'secret')
    fs.writeFileSync(file, 'the board owns these words\n')
    fs.writeFileSync(secret, 'outside private words\n')
    const lstat = fs.lstatSync
    let swapped = false
    const swap = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const stat = (lstat as (...values: unknown[]) => fs.Stats | undefined)(...args)
      if (args[0] === file && !swapped) {
        swapped = true
        fs.renameSync(file, away)
        fs.linkSync(secret, file)
      }
      return stat
    }) as typeof fs.lstatSync)
    try {
      expect(() => disk.read('multiplayer.state')).toThrow()
      expect(swapped).toBe(true)
    } finally { swap.mockRestore() }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a symlinked profile mirror never replaces the owner name', async () => {
  const { HomeFile } = await import('./home_file')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'storage-profile-link-')))
  const data = path.join(root, 'data')
  const home = path.join(root, 'home')
  const outside = path.join(root, 'outside')
  try {
    fs.mkdirSync(data, { mode: 0o700 })
    fs.mkdirSync(home, { mode: 0o700 })
    fs.mkdirSync(outside, { mode: 0o700 })
    const first = HomeFile.open(data, { home })
    try {
      first.setting_set('profile_name', 'Maya Lin')
    } finally {
      first.close()
    }
    const profile = path.join(home, 'profile.json')
    const target = path.join(outside, 'profile.json')
    fs.writeFileSync(target, '{"name":"Outside"}\n', { mode: 0o600 })
    fs.rmSync(profile)
    fs.symlinkSync(target, profile)
    let kept: string | null | 'refused'
    try {
      const reopened = HomeFile.open(data, { home })
      try {
        kept = reopened.setting_get('profile_name')
      } finally {
        reopened.close()
      }
    } catch {
      kept = 'refused'
    }
    expect(kept === 'refused' || kept === 'Maya Lin').toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('opening storage tightens loose board data directories', async () => {
  const { HomeFile } = await import('./home_file')
  const { folder_hold } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-loose-storage-')))
  const old_umask = process.umask(0o002)
  try {
    fs.chmodSync(root, 0o755)
    const file = HomeFile.open(root)
    file.close()
    expect(fs.statSync(root).mode & 0o077).toBe(0)
    fs.chmodSync(root, 0o755)
    const held = await folder_hold(root, true)
    expect(held).not.toBeNull()
    held!.close()
    expect(fs.statSync(root).mode & 0o077).toBe(0)
  } finally {
    process.umask(old_umask)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed directory sync after a home database rename still opens it', async () => {
  const { spyOn } = await import('bun:test')
  const fs = (await import('node:fs')).default
  const os = (await import('node:os')).default
  const path = (await import('node:path')).default
  const { HomeFile } = await import('./home_file')
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-rename-sync-')))
  const file = path.join(directory, 'home.sqlite')
  const sync = fs.fsyncSync.bind(fs)
  const failing = spyOn(fs, 'fsyncSync').mockImplementation((fd: number, ...rest: unknown[]) => {
    if (fs.fstatSync(fd).isDirectory()) {
      throw Object.assign(new Error('EIO'), { code: 'EIO' })
    }
    return (sync as (fd: number, ...args: unknown[]) => number)(fd, ...rest)
  })
  let failure: string | null = null
  try {
    try {
      const store = HomeFile.open(directory)
      try {
        expect(store.setting_get('profile_name')).toBeNull()
      } finally {
        store.close()
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : 'unknown error'
    }
  } finally {
    failing.mockRestore()
  }
  try {
    expect(fs.existsSync(file)).toBe(true)
    expect(failure).toBeNull()
    const reopened = HomeFile.open(directory)
    try {
      expect(reopened.setting_get('profile_name')).toBeNull()
    } finally {
      reopened.close()
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a saved startup file survives a directory sync failure after its rename', () => {
  const saved = [
    ['whiteboard.key', Buffer.from('a'.repeat(64))],
    ['takeover.key', Buffer.from('b'.repeat(64))],
    ['drawing.image', Buffer.from('a saved drawing')],
  ] as const
  for (const [name, bytes] of saved) {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'saved-sync-')))
    const disk = disk_open(directory)
    const file = path.join(directory, name)
    const real = fs.fsyncSync
    let failed = false
    fs.fsyncSync = ((fd: number, ...rest: []) => {
      if (!failed && fs.fstatSync(fd).isDirectory() && fs.existsSync(file) &&
          !fs.existsSync(`${file}.tmp`)) {
        failed = true
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      return (real as (fd: number, ...args: []) => void)(fd, ...rest)
    }) as typeof fs.fsyncSync
    try {
      expect(() => disk.write_atomic(name, bytes)).not.toThrow()
      expect(failed).toBe(true)
      expect(disk.read(name)).toEqual(new Uint8Array(bytes))
    } finally {
      fs.fsyncSync = real
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }
})

test('a bootstrap retire whose directory sync fails still leaves the root retired', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'retire-sync-')))
  const storage = session_storage(root)
  for (const name of ['board.snapshot', 'native.journal']) {
    fs.writeFileSync(path.join(root, name), encoded)
  }
  const real = fs.fsyncSync
  let failed = false
  fs.fsyncSync = ((fd: number, ...rest: []) => {
    if (!failed && fs.fstatSync(fd).isDirectory() &&
        !fs.existsSync(path.join(root, 'board.snapshot'))) {
      failed = true
      throw Object.assign(new Error('EIO'), { code: 'EIO' })
    }
    return (real as (fd: number, ...args: []) => void)(fd, ...rest)
  }) as typeof fs.fsyncSync
  try {
    expect(() => storage.root_bootstrap_retire()).not.toThrow()
    expect(failed).toBe(true)
    expect(fs.existsSync(path.join(root, 'board.snapshot'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'native.journal'))).toBe(false)
  } finally {
    fs.fsyncSync = real
    fs.rmSync(root, { recursive: true, force: true })
  }
})
