import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { disk_open, session_storage, type Disk } from './storage'

test('a damaged blob index is set aside and board media is rebuilt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-blob-index-'))
  try {
    const session = '0123456789abcdef'
    const one = Buffer.from('one picture kept in the default board')
    const two = Buffer.from('another picture kept in a named board')
    const shared = Buffer.from('a picture shared by both boards')
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
    const oneHash = hash(one)
    const twoHash = hash(two)
    const sharedHash = hash(shared)
    const home = disk_open(root)
    home.picture_write(oneHash, one)
    home.picture_write(sharedHash, shared)
    const named = session_storage(root).disk_board(session)
    named.picture_write(twoHash, two)
    named.picture_write(sharedHash, shared)

    const damaged = Buffer.alloc(4096, 0x5a)
    fs.writeFileSync(path.join(root, 'blobs.sqlite'), damaged)

    let reopened: Disk | undefined
    expect(() => {
      reopened = disk_open(root)
    }).not.toThrow()
    expect(reopened!.picture_hashes()).toEqual([oneHash, sharedHash].sort())
    expect(reopened!.picture_read(oneHash)).toEqual(new Uint8Array(one))
    expect(reopened!.picture_read(sharedHash)).toEqual(new Uint8Array(shared))
    reopened = session_storage(root).disk_board(session)
    expect(reopened.picture_hashes()).toEqual([sharedHash, twoHash].sort())
    expect(reopened.picture_read(twoHash)).toEqual(new Uint8Array(two))
    expect(fs.readFileSync(path.join(root, 'blobs', oneHash))).toEqual(one)
    expect(fs.readFileSync(path.join(root, 'blobs', twoHash))).toEqual(two)
    expect(fs.readFileSync(path.join(root, 'blobs', sharedHash))).toEqual(shared)
    expect(fs.readFileSync(path.join(root, 'pictures', oneHash))).toEqual(one)
    expect(fs.readFileSync(path.join(root, 'pictures', sharedHash))).toEqual(shared)
    const boardDir = path.join(root, 'sessions', session, 'pictures')
    expect(fs.readFileSync(path.join(boardDir, twoHash))).toEqual(two)
    expect(fs.readFileSync(path.join(boardDir, sharedHash))).toEqual(shared)
    const copies = fs.readdirSync(root).filter((name) => name.startsWith('blobs.sqlite'))
    expect(copies.some((name) => {
      const file = path.join(root, name)
      return name !== 'blobs.sqlite' && fs.statSync(file).isFile() &&
        fs.readFileSync(file).equals(damaged)
    })).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a media file whose index commit was lost at power cut is kept at startup', async () => {
  const { sqlite_open, sqlite_write } = await import('../runtime/sqlite')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lost-row-blob-'))
  try {
    const bytes = Buffer.from('a picture written just before the power cut')
    const sha = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(root)
    disk.picture_write(sha, bytes)

    const db = sqlite_open(path.join(root, 'blobs.sqlite'))
    sqlite_write(db, () => {
      db.prepare('DELETE FROM media WHERE sha256 = ?').run(sha)
    })
    db.close()

    const reopened = disk_open(root)
    expect(reopened.picture_hashes()).toContain(sha)
    expect(reopened.picture_read(sha)).toEqual(new Uint8Array(bytes))
    expect(fs.existsSync(path.join(root, 'blobs', sha))).toBe(true)
    expect(fs.existsSync(path.join(root, 'pictures', sha))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }

  const obsoleteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsolete-row-blob-'))
  try {
    const bytes = Buffer.from('a picture orphaned long ago')
    const sha = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(obsoleteRoot)
    disk.picture_write(sha, bytes)

    const db = sqlite_open(path.join(obsoleteRoot, 'blobs.sqlite'))
    sqlite_write(db, () => {
      db.prepare('DELETE FROM media WHERE sha256 = ?').run(sha)
    })
    db.close()

    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    for (const file of [
      path.join(obsoleteRoot, 'blobs', sha),
      path.join(obsoleteRoot, 'pictures', sha),
    ]) {
      fs.utimesSync(file, old, old)
    }

    const reopened = disk_open(obsoleteRoot)
    expect(reopened.picture_hashes()).toEqual([])
    expect(fs.existsSync(path.join(obsoleteRoot, 'blobs', sha))).toBe(false)
    expect(fs.existsSync(path.join(obsoleteRoot, 'pictures', sha))).toBe(false)
  } finally {
    fs.rmSync(obsoleteRoot, { recursive: true, force: true })
  }
})

test('a renewed video on one board leaves the other board dated as before', async () => {
  const { video_unsent_ms_max } = await import('../shared/chat_video')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { BoardVideos } = await import('./board_videos')
  const a = '14e353d61400000b'
  const b = '14e353d61400000c'
  const time = new VirtualTime()
  const now = time.now_ms()
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renewed-video-'))
  try {
    const storage = session_storage(root)
    const send = async (disk: Disk, at: number) => {
      const upload = await disk.video_upload(at)
      await upload.write(bytes)
      await upload.keep(sha256, at)
    }
    const left = storage.disk_board(a)
    const right = storage.disk_board(b)
    await send(left, now)
    await send(right, now)
    await send(left, now + 2000)

    expect(left.video_info(sha256)?.modified_ms).toBe(now + 2000)
    expect(right.video_info(sha256)?.modified_ms).toBe(now)
    const mirrorA = path.join(root, 'sessions', a, 'videos', sha256)
    const mirrorB = path.join(root, 'sessions', b, 'videos', sha256)
    expect(Math.round(fs.statSync(mirrorA).mtimeMs)).toBe(now + 2000)
    expect(Math.round(fs.statSync(mirrorB).mtimeMs)).toBe(now)
    expect(fs.statSync(mirrorA).ino).toBe(fs.statSync(path.join(root, 'blobs', sha256)).ino)
    const reopened = storage.disk_board(b)
    expect(reopened.video_info(sha256)?.modified_ms).toBe(now)
    expect(Math.round(fs.statSync(mirrorB).mtimeMs)).toBe(now)
    time.advance(video_unsent_ms_max - 1000)
    const videos = new BoardVideos(reopened, time, () => new Set())
    expect(videos.sweep()).toBe(0)
    expect(reopened.video_info(sha256)).not.toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a whole mirror keeps the picture when the stored blob is damaged', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repaired-blob-'))
  try {
    const bytes = Buffer.from('a whole picture whose stored blob was damaged')
    const sha = createHash('sha256').update(bytes).digest('hex')
    const home = disk_open(root)
    home.picture_write(sha, bytes)
    const mirror = path.join(root, 'pictures', sha)
    const blob = path.join(root, 'blobs', sha)
    fs.rmSync(mirror)
    fs.writeFileSync(mirror, bytes)
    const damaged = Buffer.from(bytes)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(blob, damaged)

    const reopened = disk_open(root)
    expect(Buffer.from(reopened.picture_read(sha) ?? [])).toEqual(bytes)
    expect(fs.readFileSync(blob)).toEqual(bytes)
    expect(fs.readFileSync(mirror)).toEqual(bytes)
    expect(fs.statSync(blob).ino).toBe(fs.statSync(mirror).ino)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('revoking an upload after publication collects its uncommitted blob', async () => {
  const { spyOn } = await import('bun:test')
  const { time_real } = await import('../shared/time')
  const { BoardRegistry } = await import('./board_registry')
  const { body_admit } = await import('./http_body')
  const { video_put_route } = await import('./http_video')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-revoked-blob-'))
  const storage = session_storage(root)
  let next_id = 0
  const env = {
    time: time_real,
    disk: disk_open(root),
    disk_board: storage.disk_board,
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  const original_link = fs.promises.link.bind(fs.promises)
  let fault: ReturnType<typeof spyOn> | undefined
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const grant = registry.agent_grant(session, 'initial')
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const target = path.join(root, 'blobs', sha256)
    const request = new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
      body: bytes,
    })
    body_admit(request, grant)
    fault = spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
      await original_link(from, to)
      if (String(to) === target) {
        const key = '1'.repeat(64)
        const revision = registry.membership_revision(key, session)
        registry.change_members(key, session, null, 'initial', revision)
      }
    })
    const response = await video_put_route(request, registry, session, () => true)
    fault.mockRestore()
    fault = undefined
    expect(response.status).toBe(403)
    const videos = path.join(root, 'sessions', session, 'videos')
    expect(fs.readdirSync(videos)).toEqual([])
    expect(fs.existsSync(target)).toBe(false)
  } finally {
    fault?.mockRestore()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 15_000)

test('renewing a shared video on one board leaves another board video eligible', async () => {
  const { video_unsent_ms_max } = await import('../shared/chat_video')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { BoardVideos } = await import('./board_videos')
  const a = '14e353d61400000b'
  const b = '14e353d61400000c'
  const webm = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 1)])
  const hash = createHash('sha256').update(webm).digest('hex')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-shared-'))
  const storage = session_storage(root)
  const t0 = new VirtualTime().now_ms()
  const t1 = t0 + 2 * video_unsent_ms_max
  try {
    const send = async (disk: Disk, at: number) => {
      const upload = await disk.video_upload(at)
      await upload.write(webm)
      await upload.keep(hash, at)
    }
    const legacy_put = (directory: string, at: number) => {
      fs.mkdirSync(directory, { recursive: true })
      const file = path.join(directory, hash)
      const temp = path.join(directory, '1'.repeat(32) + '.part')
      fs.writeFileSync(temp, webm, { flag: 'wx' })
      fs.utimesSync(temp, at / 1000, at / 1000)
      fs.renameSync(temp, file)
    }
    const clock_at = (wall_ms: number) => {
      const time = new VirtualTime()
      time.wall_step(wall_ms - time.now_ms())
      return time
    }
    await send(storage.disk_board(a), t0)
    await send(storage.disk_board(b), t0)
    legacy_put(path.join(root, 'sessions', a, 'videos'), t1)
    const disk_a = storage.disk_board(a)
    expect(disk_a.video_info(hash)?.modified_ms).toBe(t1)
    const time = clock_at(t1)
    const videos_a = new BoardVideos(disk_a, time, () => new Set())
    expect(videos_a.sweep()).toBe(0)
    const mirror_b = path.join(root, 'sessions', b, 'videos', hash)
    expect(Math.round(fs.statSync(mirror_b).mtimeMs)).toBe(t0)
    fs.writeFileSync(path.join(root, 'blobs.sqlite'), Buffer.alloc(4096, 0x5a))
    const disk_b = storage.disk_board(b)
    expect(disk_b.video_info(hash)?.modified_ms).toBe(t0)
    const videos_b = new BoardVideos(disk_b, time, () => new Set())
    expect(videos_b.sweep()).toBe(1)
    expect(videos_b.kept_named(hash)).toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed picture write leaves no row without a mirror to lose on reopen', async () => {
  const { spyOn } = await import('bun:test')
  const { png_make, red } = await import('../../tests/picture_file')
  const { BoardPictures, sha256 } = await import('./board_pictures')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-write-fault-'))
  try {
    const picture = (shade: number) =>
      png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])
    const disk = disk_open(root)
    const pictures = BoardPictures.open(disk)
    expect(typeof pictures.put(picture(0), 1000)).toBe('object')

    const kept = picture(1)
    const hash = sha256(kept)
    const real = fs.fsyncSync
    let directory_syncs = 0
    const fault = spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (fs.fstatSync(fd).isDirectory()) {
        directory_syncs += 1
        if (directory_syncs === 2 || directory_syncs === 3) {
          throw new Error('directory sync failed')
        }
      }
      return real(fd)
    })
    let failed = false
    try {
      pictures.put(kept, 2000)
    } catch {
      failed = true
    } finally {
      fault.mockRestore()
    }

    expect(failed).toBe(true)
    for (const listed of disk.picture_hashes()) {
      expect(fs.existsSync(path.join(root, 'pictures', listed))).toBe(true)
    }
    expect(typeof pictures.put(kept, 2000)).toBe('object')
    const reopened = BoardPictures.open(disk_open(root))
    expect(reopened.info(hash)).not.toBeNull()
    expect(fs.existsSync(path.join(root, 'pictures', hash))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed voice publication sweeps its uncommitted sealed blob', async () => {
  const { spyOn } = await import('bun:test')
  const { VoiceKeep } = await import('./voice_keep')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-publish-sync-'))
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 7)])
  const sha256 = createHash('sha256').update(audio).digest('hex')
  const target = path.join(root, 'blobs', sha256)
  const at_ms = 1_700_000_000_000
  const note = {
    session: '14e353d61400000b',
    request_id: '01a2842e-0f13-7f76-89f9-0123456789ab',
    at_ms,
    audio,
    ref: {
      session: '14e353d61400000b',
      type: 'audio/webm' as const,
      bytes: audio.length,
      sha256,
      seconds: 1,
    },
  }
  const errors: string[] = []
  const store = new VoiceKeep({
    directory: path.join(root, 'telemetry', 'voice'),
    blob_root: root,
    now_ms: () => at_ms,
    log: (line) => errors.push(line),
  })
  const link = fs.promises.link.bind(fs.promises)
  const sync = fs.fsyncSync.bind(fs)
  let linked = false
  const moves = spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
    await link(from, to)
    if (String(to) === target) linked = true
  })
  const syncs = spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
    sync(fd)
    if (linked && fs.fstatSync(fd).isDirectory()) throw new Error('EIO')
  })
  try {
    expect(store.keep(note)).toBe(true)
    await store.settled()
  } finally {
    syncs.mockRestore()
    moves.mockRestore()
  }
  try {
    expect(errors).toHaveLength(1)
    expect(fs.existsSync(target)).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed video mirror sync leaves no kept video or blob', async () => {
  const { spyOn } = await import('bun:test')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { BoardVideos, video_admit } = await import('./board_videos')
  const session = '14e353d61400000b'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-mirror-fault-'))
  try {
    const disk = session_storage(root).disk_board(session)
    const time = new VirtualTime()
    const videos = new BoardVideos(disk, time, () => new Set())
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(500, 3)])
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const videos_dir = path.join(root, 'sessions', session, 'videos')
    const room = video_admit(session, videos, bytes.length)
    if (typeof room === 'string') throw new Error(room)
    const upload = await videos.upload()
    await upload.write(bytes)
    const dir_stat = fs.statSync(videos_dir)
    const sync = fs.fsyncSync.bind(fs)
    const fault = spyOn(fs, 'fsyncSync').mockImplementation(((fd: number) => {
      const stat = fs.fstatSync(fd)
      if (stat.isDirectory() && stat.dev === dir_stat.dev && stat.ino === dir_stat.ino) {
        throw Object.assign(new Error('directory sync failed'), { code: 'EIO' })
      }
      return sync(fd)
    }) as typeof fs.fsyncSync)
    let failed = false
    try {
      await videos.keep(upload, sha256)
    } catch {
      failed = true
    } finally {
      fault.mockRestore()
      room()
    }
    if (failed) await upload.discard()
    expect(failed).toBe(true)
    expect(videos.kept_named(sha256)).toBeNull()
    expect(videos.bytes_kept()).toBe(0)
    expect(fs.existsSync(path.join(root, 'blobs', sha256))).toBe(false)
    expect(fs.existsSync(path.join(videos_dir, sha256))).toBe(false)
    const next = video_admit(session, videos, bytes.length)
    if (typeof next === 'string') throw new Error(next)
    try {
      const retry = await videos.upload()
      await retry.write(bytes)
      await videos.keep(retry, sha256)
    } finally {
      next()
    }
    expect(videos.kept_named(sha256)).not.toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a voice note publishes its recording over a damaged shared blob', async () => {
  const { VoiceKeep } = await import('./voice_keep')
  const { telemetry_day } = await import('./telemetry_store')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-voice-blob-'))
  const at_ms = 1_700_000_000_000
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(96, 5)])
  const sha256 = createHash('sha256').update(audio).digest('hex')
  const errors: string[] = []
  try {
    const disk = disk_open(root)
    const upload = await disk.video_upload(at_ms)
    await upload.write(audio)
    await upload.keep(sha256, at_ms)

    const damaged = Buffer.from(audio)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(path.join(root, 'blobs', sha256), damaged)

    const directory = path.join(root, 'telemetry', 'voice')
    const store = new VoiceKeep({
      directory,
      blob_root: root,
      now_ms: () => at_ms,
      log: (line) => errors.push(line),
    })
    const note = {
      session: '14e353d61400000b',
      request_id: 'req1',
      at_ms,
      audio,
      ref: {
        session: '14e353d61400000b',
        type: 'audio/webm' as const,
        bytes: audio.length,
        sha256,
        seconds: 1,
      },
    }
    expect(store.keep(note)).toBe(true)
    await store.settled()
    expect(errors).toEqual([])
    const dayFile = path.join(directory, telemetry_day(at_ms), `req1-${sha256}.webm`)
    expect(fs.readFileSync(dayFile)).toEqual(audio)
    expect(fs.readFileSync(path.join(root, 'blobs', sha256))).toEqual(audio)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a video saved again at the same time repairs a damaged shared blob', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-video-blob-'))
  const at_ms = 1_700_000_000_000
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(128, 9)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  try {
    const disk = disk_open(root)
    const save = async () => {
      const upload = await disk.video_upload(at_ms)
      await upload.write(bytes)
      await upload.keep(sha256, at_ms)
    }
    await save()
    const damaged = Buffer.from(bytes)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(path.join(root, 'blobs', sha256), damaged)

    await save()
    const kept = await disk.video_blob(sha256)
    expect(kept).not.toBeNull()
    expect(Buffer.from(await kept!.arrayBuffer())).toEqual(bytes)
    expect(fs.readFileSync(path.join(root, 'blobs', sha256))).toEqual(bytes)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a picture put on another board replaces a damaged existing blob', async () => {
  const { png_make, red } = await import('../../tests/picture_file')
  const { BoardPictures, sha256 } = await import('./board_pictures')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-existing-blob-'))
  try {
    const bytes = png_make(4, 3, () => red)
    const hash = sha256(bytes)
    const storage = session_storage(root)
    const left = storage.disk_board('14e353d61400000b')
    expect(BoardPictures.open(left).put(bytes)).toMatchObject({ hash, bytes: bytes.length })
    const damaged = Buffer.from(bytes)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(path.join(root, 'blobs', hash), damaged)

    const right = storage.disk_board('14e353d61400000c')
    const pictures = BoardPictures.open(right)
    expect(pictures.put(bytes)).toMatchObject({ hash, bytes: bytes.length })
    expect(Buffer.from(pictures.read(hash) ?? [])).toEqual(bytes)
    expect(fs.readFileSync(path.join(root, 'blobs', hash))).toEqual(bytes)
    expect(() => BoardPictures.open(storage.disk_board('14e353d61400000b'))).not.toThrow()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed picture removal keeps its row for the next save to reopen', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-remove-fault-'))
  try {
    const one = Buffer.from('a picture whose mirror cannot be removed')
    const two = Buffer.from('a picture saved into a later slot')
    const name = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
    const oneHash = name(one)
    const twoHash = name(two)
    const disk = disk_open(root)
    disk.picture_write(oneHash, one, 1000)
    const mirror = path.join(root, 'pictures', oneHash)
    const remove = fs.rmSync.bind(fs)
    let armed = true
    const fault = spyOn(fs, 'rmSync').mockImplementation(((
      target: fs.PathLike, options?: fs.RmOptions,
    ) => {
      if (armed && path.resolve(String(target)) === mirror) {
        armed = false
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      }
      return remove(target, options)
    }) as typeof fs.rmSync)
    let failed = false
    try {
      disk.picture_remove(oneHash)
    } catch {
      failed = true
    } finally {
      fault.mockRestore()
    }
    expect(failed).toBe(true)
    expect(disk.picture_hashes()).toEqual([oneHash])
    expect(disk.picture_modified_ms?.(oneHash)).toBe(1000)
    expect(Buffer.from(disk.picture_read(oneHash) ?? [])).toEqual(one)
    expect(fs.existsSync(mirror)).toBe(true)
    disk.picture_write(twoHash, two, 2000)
    const reopened = disk_open(root)
    expect(reopened.picture_hashes()).toEqual([oneHash, twoHash].sort())
    expect(Buffer.from(reopened.picture_read(oneHash) ?? [])).toEqual(one)
    expect(Buffer.from(reopened.picture_read(twoHash) ?? [])).toEqual(two)
    expect(fs.existsSync(mirror)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed picture insert leaves no orphaned mirror', async () => {
  const { sqlite_open } = await import('../runtime/sqlite')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-insert-'))
  try {
    const disk = disk_open(root)
    disk.picture_write('0'.repeat(64), Buffer.from('seed'))
    const db = sqlite_open(path.join(root, 'blobs.sqlite'))
    db.exec("CREATE TRIGGER refuse BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'no'); END")
    expect(() => disk.picture_write('a'.repeat(64), Buffer.from('failed'))).toThrow()
    db.close()
    expect(fs.existsSync(path.join(root, 'pictures', 'a'.repeat(64)))).toBe(false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('a failed video rollback leaves no rowless mirror when unlink fails', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-rollback-'))
  try {
    const upload = await disk_open(root).video_upload(1000)
    const mirror = path.join(root, 'videos', 'a'.repeat(64))
    await upload.write(Buffer.from('1a45dfa3', 'hex'))
    const rename = fs.promises.rename.bind(fs.promises)
    const bad = spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to)
      if (String(to) === mirror) throw new Error('EIO')
    })
    const unlink = spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('EBUSY') })
    await expect(upload.keep('a'.repeat(64), 1000)).rejects.toThrow()
    for (const spy of [bad, unlink]) spy.mockRestore()
    expect(fs.existsSync(mirror)).toBe(false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('a verified mirror repairs a truncated sealed blob at startup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'truncated-sealed-blob-'))
  try {
    const bytes = Buffer.from('a whole picture paired with a truncated sealed blob')
    const sha = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(root)
    disk.picture_write(sha, bytes)
    const mirror = path.join(root, 'pictures', sha)
    const blob = path.join(root, 'blobs', sha)
    fs.rmSync(mirror)
    fs.writeFileSync(mirror, bytes)
    fs.writeFileSync(blob, bytes.subarray(0, bytes.length - 1))

    let reopened: Disk | undefined
    expect(() => {
      reopened = disk_open(root)
    }).not.toThrow()
    expect(Buffer.from(reopened!.picture_read(sha) ?? [])).toEqual(bytes)
    expect(fs.readFileSync(blob)).toEqual(bytes)
    expect(fs.readFileSync(mirror)).toEqual(bytes)
    expect(fs.statSync(blob).ino).toBe(fs.statSync(mirror).ino)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a whole blob repairs a damaged video mirror on reopen', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-video-mirror-'))
  try {
    const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
    const hash = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(root)
    const upload = await disk.video_upload(1000)
    await upload.write(bytes)
    await upload.keep(hash, 1000)
    const mirror = path.join(root, 'videos', hash)
    fs.rmSync(mirror)
    const damaged = Buffer.from(bytes)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(mirror, damaged)

    const reopened = disk_open(root)
    expect(reopened.video_info(hash)).toMatchObject({ name: hash, bytes: bytes.length })
    const kept = await reopened.video_blob(hash)
    expect(kept).not.toBeNull()
    expect(Buffer.from(await kept!.arrayBuffer())).toEqual(bytes)
    expect(fs.readFileSync(mirror)).toEqual(bytes)
    expect(fs.statSync(mirror).ino).toBe(fs.statSync(path.join(root, 'blobs', hash)).ino)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a damaged shared mirror reopens with its board date and is repaired', async () => {
  const a = '14e353d61400000b'
  const b = '14e353d61400000c'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-shared-mirror-'))
  try {
    const storage = session_storage(root)
    const video = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
    const hash = createHash('sha256').update(video).digest('hex')
    const send = async (disk: Disk, at: number) => {
      const upload = await disk.video_upload(at)
      await upload.write(video)
      await upload.keep(hash, at)
    }
    await send(storage.disk_board(a), 1000)
    await send(storage.disk_board(b), 1000)
    await send(storage.disk_board(a), 2000)

    const picture = Buffer.from('a shared picture kept by two boards')
    const picHash = createHash('sha256').update(picture).digest('hex')
    storage.disk_board(a).picture_write(picHash, picture, 1000)
    storage.disk_board(b).picture_write(picHash, picture, 5000)

    const videoMirror = path.join(root, 'sessions', b, 'videos', hash)
    const badVideo = Buffer.from(video)
    badVideo[badVideo.length - 1] = badVideo[badVideo.length - 1]! ^ 1
    fs.rmSync(videoMirror)
    fs.writeFileSync(videoMirror, badVideo)
    const pictureMirror = path.join(root, 'sessions', b, 'pictures', picHash)
    const badPicture = Buffer.from(picture)
    badPicture[0] = badPicture[0]! ^ 1
    fs.rmSync(pictureMirror)
    fs.writeFileSync(pictureMirror, badPicture)

    const reopened = storage.disk_board(b)
    expect(reopened.video_info(hash)?.modified_ms).toBe(1000)
    expect(fs.readFileSync(videoMirror)).toEqual(video)
    expect(Math.round(fs.statSync(videoMirror).mtimeMs)).toBe(1000)
    expect(reopened.picture_modified_ms?.(picHash)).toBe(5000)
    expect(Buffer.from(reopened.picture_read(picHash) ?? [])).toEqual(picture)
    expect(fs.readFileSync(pictureMirror)).toEqual(picture)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a cut-short blob index is set aside and the picture is rebuilt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'truncated-blob-index-'))
  try {
    const bytes = Buffer.from('a picture kept beside a cut-short blob index')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(root)
    disk.picture_write(sha256, bytes, 1000)
    expect(disk.picture_hashes()).toEqual([sha256])

    const dbFile = path.join(root, 'blobs.sqlite')
    const whole = fs.readFileSync(dbFile)
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(dbFile + suffix, { force: true })
    }
    fs.writeFileSync(dbFile, whole.subarray(0, 100))

    let reopened: Disk | undefined
    expect(() => {
      reopened = disk_open(root)
    }).not.toThrow()
    expect(reopened!.picture_hashes()).toEqual([sha256])
    expect(Buffer.from(reopened!.picture_read(sha256) ?? [])).toEqual(bytes)
    expect(fs.existsSync(path.join(root, 'pictures', sha256))).toBe(true)
    expect(fs.existsSync(path.join(root, 'blobs', sha256))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('opening sweeps a crash-orphaned link working copy from the shared blobs folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-link-temp-'))
  try {
    const bytes = Buffer.from('a picture kept beside a crashed link working copy')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(root)
    disk.picture_write(sha256, bytes, 1000)
    const temp = path.join(root, 'blobs', `.link-${'a'.repeat(16)}`)
    fs.writeFileSync(temp, Buffer.from('working copy left by a crash before rename'))
    expect(fs.existsSync(temp)).toBe(true)

    disk_open(root)
    expect(fs.existsSync(temp)).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed video renewal restores its date and mirror date', async () => {
  const { spyOn } = await import('bun:test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'failed-video-renewal-'))
  try {
    const disk = disk_open(root)
    const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const t0 = 1_700_000_000_000
    const t1 = t0 + 2000
    const first = await disk.video_upload(t0)
    await first.write(bytes)
    await first.keep(sha256, t0)
    expect(disk.video_info(sha256)?.modified_ms).toBe(t0)

    const renew = await disk.video_upload(t1)
    await renew.write(bytes)
    const mirror = path.join(root, 'videos', sha256)
    const rename = fs.promises.rename.bind(fs.promises)
    const fault = spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to)
      if (String(to) === mirror) throw Object.assign(new Error('EIO'), { code: 'EIO' })
    })
    let failed = false
    try {
      await renew.keep(sha256, t1)
    } catch {
      failed = true
    } finally {
      fault.mockRestore()
    }
    await renew.discard()
    expect(failed).toBe(true)
    expect(disk.video_info(sha256)?.modified_ms).toBe(t0)
    expect(Math.round(fs.statSync(mirror).mtimeMs)).toBe(t0)
    const reopened = disk_open(root)
    expect(reopened.video_info(sha256)?.modified_ms).toBe(t0)
    expect(Math.round(fs.statSync(mirror).mtimeMs)).toBe(t0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a damaged index entry in a header-valid blob index is rebuilt', async () => {
  const { sqlite_open } = await import('../runtime/sqlite')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-index-entry-'))
  try {
    const items = Array.from({ length: 5 }, (_, i) => {
      const bytes = Buffer.from(`small picture ${i}`)
      return { bytes, hash: createHash('sha256').update(bytes).digest('hex') }
    })
    const disk = disk_open(root)
    for (const [i, item] of items.entries()) disk.picture_write(item.hash, item.bytes, 1000 + i)
    const file = path.join(root, 'blobs.sqlite')
    const db = sqlite_open(file)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const rootpage = Number(db.prepare(
      "SELECT rootpage FROM sqlite_master WHERE name = 'sqlite_autoindex_media_1'",
    ).get()?.rootpage)
    db.close()
    for (const suffix of ['-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true })
    const bytes = fs.readFileSync(file)
    const start = (rootpage - 1) * 4096
    const at = bytes.indexOf(Buffer.from(items[0]!.hash, 'latin1'), start)
    expect(at).toBeGreaterThanOrEqual(start)
    const corrupt = Buffer.from(bytes)
    corrupt[at - 16] = corrupt[at - 16]! ^ 0xff
    fs.rmSync(file)
    fs.writeFileSync(file, corrupt)

    let reopened: Disk | undefined
    expect(() => {
      reopened = disk_open(root)
    }).not.toThrow()
    expect(reopened!.picture_hashes()).toEqual(items.map((item) => item.hash).sort())
    for (const item of items) {
      expect(Buffer.from(reopened!.picture_read(item.hash) ?? []).equals(item.bytes)).toBe(true)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

const shared_video = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
const shared_video_hash = createHash('sha256').update(shared_video).digest('hex')

async function shared_video_save(disk: Disk, at: number) {
  const upload = await disk.video_upload(at)
  await upload.write(shared_video)
  await upload.keep(shared_video_hash, at)
}

function shared_video_damage(file: string) {
  const bytes = Buffer.from(shared_video)
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1
  fs.rmSync(file)
  fs.writeFileSync(file, bytes)
}

test('repairing a damaged shared video blob preserves the other board date', async () => {
  const a = '14e353d61400000b'
  const b = '14e353d61400000c'
  const t0 = 1_700_000_000_000
  const t1 = t0 + 2000
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-video-repair-date-'))
  try {
    const storage = session_storage(root)
    const mirrorA = path.join(root, 'sessions', a, 'videos', shared_video_hash)
    const mirrorB = path.join(root, 'sessions', b, 'videos', shared_video_hash)
    const blob = path.join(root, 'blobs', shared_video_hash)
    await shared_video_save(storage.disk_board(a), t0)
    await shared_video_save(storage.disk_board(b), t1)
    shared_video_damage(blob)

    const reopenedB = storage.disk_board(b)
    expect(reopenedB.video_info(shared_video_hash)?.modified_ms).toBe(t1)
    expect(fs.readFileSync(blob)).toEqual(shared_video)
    expect(Math.round(fs.statSync(mirrorB).mtimeMs)).toBe(t1)
    expect(Math.round(fs.statSync(mirrorA).mtimeMs)).toBe(t0)

    fs.writeFileSync(path.join(root, 'blobs.sqlite'), Buffer.alloc(4096, 0x5a))
    const reopenedA = storage.disk_board(a)
    expect(reopenedA.video_info(shared_video_hash)?.modified_ms).toBe(t0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('repairing a shared blob keeps a damaged other mirror date', async () => {
  const a = '14e353d61400000b'
  const b = '14e353d61400000c'
  const t0 = 1_700_000_000_000
  const t1 = t0 + 2000
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-other-mirror-date-'))
  try {
    const storage = session_storage(root)
    const mirrorA = path.join(root, 'sessions', a, 'videos', shared_video_hash)
    const mirrorB = path.join(root, 'sessions', b, 'videos', shared_video_hash)
    const blob = path.join(root, 'blobs', shared_video_hash)
    await shared_video_save(storage.disk_board(a), t0)
    await shared_video_save(storage.disk_board(b), t1)
    shared_video_damage(blob)
    shared_video_damage(mirrorB)
    expect(Math.round(fs.statSync(mirrorB).mtimeMs)).not.toBe(t1)

    storage.disk_board(a)
    expect(fs.readFileSync(blob)).toEqual(shared_video)
    expect(fs.readFileSync(mirrorB)).toEqual(shared_video)
    expect(Math.round(fs.statSync(mirrorB).mtimeMs)).toBe(t1)
    expect(Math.round(fs.statSync(mirrorA).mtimeMs)).toBe(t0)
    const reopened = storage.disk_board(b)
    expect(reopened.video_info(shared_video_hash)?.modified_ms).toBe(t1)
    expect(Math.round(fs.statSync(mirrorB).mtimeMs)).toBe(t1)
    expect(Math.round(fs.statSync(mirrorA).mtimeMs)).toBe(t0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable shared video blob is repaired from a whole mirror on open', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unreadable-video-blob-'))
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const blob = path.join(root, 'blobs', sha256)
  const mirror = path.join(root, 'videos', sha256)
  try {
    const disk = disk_open(root)
    const upload = await disk.video_upload(1_700_000_000_000)
    await upload.write(bytes)
    await upload.keep(sha256, 1_700_000_000_000)
    fs.rmSync(mirror)
    fs.writeFileSync(mirror, bytes)
    fs.chmodSync(blob, 0o000)

    let reopened: Disk | undefined
    expect(() => {
      reopened = disk_open(root)
    }).not.toThrow()
    expect(reopened!.video_info(sha256)?.bytes).toBe(bytes.length)
    expect(fs.readFileSync(mirror)).toEqual(bytes)
    expect(fs.readFileSync(blob)).toEqual(bytes)
  } finally {
    if (fs.existsSync(blob)) fs.chmodSync(blob, 0o600)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('deleting a board during a same-time video renewal refuses cleanly', async () => {
  const { spyOn } = await import('bun:test')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { AssertionError } = await import('../shared/assert')
  const { BoardRegistry } = await import('./board_registry')
  const { video_put_route } = await import('./http_video')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-renew-delete-')))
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
  const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
  const hash = createHash('sha256').update(bytes).digest('hex')
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const target = path.join(root, 'blobs', hash)
  let armed = false
  const lstat = fs.promises.lstat
  const fault = spyOn(fs.promises, 'lstat').mockImplementation(new Proxy(lstat, {
    apply(read, receiver, args) {
      if (armed && String(args[0]) === target) {
        entered.resolve()
        return resume.promise.then(() => {
          armed = false
          return Reflect.apply(read, receiver, args)
        })
      }
      return Reflect.apply(read, receiver, args)
    },
  }))
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const disk = storage.disk_board(session)
    const first = await disk.video_upload(time.now_ms())
    await first.write(bytes)
    await first.keep(hash, time.now_ms())
    const request = new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
      body: bytes,
    })
    const current = () => registry.members(session).length > 0
    armed = true
    const answer = video_put_route(request, registry, session, current)
    await entered.promise
    expect(registry.remove(session)).toBe('removed')
    resume.resolve()
    const outcome = await answer.catch((error: unknown) => error)
    expect(outcome).not.toBeInstanceOf(AssertionError)
    expect(outcome instanceof Response ? outcome.status : 0).toBe(403)
  } finally {
    resume.resolve()
    fault.mockRestore()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('deleting a board with another video file during keep refuses cleanly', async () => {
  const { spyOn } = await import('bun:test')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { AssertionError } = await import('../shared/assert')
  const { BoardRegistry } = await import('./board_registry')
  const { video_put_route } = await import('./http_video')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-keep-delete-')))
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
  const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
  const hash = createHash('sha256').update(bytes).digest('hex')
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let mirror = ''
  const rename = fs.promises.rename.bind(fs.promises)
  const fault = spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to)
    if (String(to) === mirror) {
      entered.resolve()
      await resume.promise
    }
  })
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    mirror = path.join(root, 'sessions', session, 'videos', hash)
    fs.mkdirSync(path.dirname(mirror), { recursive: true })
    fs.writeFileSync(path.join(path.dirname(mirror), 'notes.txt'), 'mine')
    const request = new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
      body: bytes,
    })
    const current = () => registry.members(session).length > 0
    const answer = video_put_route(request, registry, session, current)
    await entered.promise
    expect(registry.remove(session)).toBe('removed')
    resume.resolve()
    const outcome = await answer.catch((error: unknown) => error)
    expect(outcome).not.toBeInstanceOf(AssertionError)
    expect(outcome instanceof Response ? outcome.status : 0).toBe(403)
  } finally {
    resume.resolve()
    fault.mockRestore()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable live server claim is never removed as stale', async () => {
  const { spyOn } = await import('bun:test')
  const { process_is_board, server_state_claim } = await import('./server_state')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-state-read-error-'))
  const directory = path.join(root, 'data')
  const program = path.join(root, 'yink.mjs')
  const file = path.join(directory, 'server.json')
  fs.mkdirSync(directory)
  fs.writeFileSync(program, "console.log('ready')\nsetInterval(() => {}, 1000)\n")
  const holder = Bun.spawn([process.execPath, program, 'serve'], { stdout: 'pipe' })
  const reader = holder.stdout.getReader()
  await reader.read()
  await reader.cancel()
  if (holder.pid === undefined) throw new Error('the holder has no pid')
  const original = `${JSON.stringify({ pid: holder.pid, port: 7357 })}\n`
  let fail_read = false
  const real_read = fs.readSync
  const read = spyOn(fs, 'readSync').mockImplementation(((...args: unknown[]) => {
    if (fail_read) {
      fail_read = false
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return (real_read as (...args: unknown[]) => unknown)(...args)
  }) as typeof fs.readSync)
  try {
    fs.writeFileSync(file, original)
    expect(process_is_board(holder.pid)).toBe(true)
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'held',
      state: { pid: holder.pid, port: 7357 },
    })
    fail_read = true
    expect(() => server_state_claim(directory, { pid: process.pid, port: 7358 })).toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe(original)
  } finally {
    read.mockRestore()
    holder.kill()
    await holder.exited
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a board deleted while its first video publish refuses with 403', async () => {
  const { spyOn } = await import('bun:test')
  const { AssertionError } = await import('../shared/assert')
  const { time_real } = await import('../shared/time')
  const { BoardRegistry } = await import('./board_registry')
  const { video_put_route } = await import('./http_video')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-delete-publish-')))
  const storage = session_storage(root)
  let next_id = 0
  const registry = BoardRegistry.open({
    time: time_real,
    disk: disk_open(root),
    disk_board: (id: string) => storage.disk_board(id),
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  })
  const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
  const blobs = path.join(root, 'blobs')
  const held = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  const mkdir = fs.promises.mkdir.bind(fs.promises)
  try {
    expect(fs.existsSync(blobs)).toBe(false)
    const fault = spyOn(fs.promises, 'mkdir').mockImplementation(((value: fs.PathLike) => {
      if (path.resolve(String(value)) !== blobs) return mkdir(value, { recursive: true })
      held.resolve()
      return go.promise.then(() => mkdir(value, { recursive: true }))
    }) as typeof fs.promises.mkdir)
    try {
      const linked = registry.link('owner')
      if (linked.kind !== 'created') throw new Error(linked.kind)
      const request = new Request(
        `http://localhost/api/whiteboard/video?session=${linked.session.id}`,
        {
          method: 'POST',
          headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
          body: bytes,
        },
      )
      const current = () => registry.members(linked.session.id).length > 0
      const answer = video_put_route(request, registry, linked.session.id, current)
      await held.promise
      expect(registry.remove(linked.session.id)).toBe('removed')
      go.resolve()
      const outcome = await answer.catch((error: unknown) => error as Response)
      expect(outcome).not.toBeInstanceOf(AssertionError)
      expect(outcome.status).toBe(403)
    } finally {
      fault.mockRestore()
    }
  } finally {
    go.resolve()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a damaged linked video reopens whole from another board mirror', async () => {
  const a = '14e353d61400000b'
  const b = '14e353d61400000c'
  const t0 = 1_700_000_000_000
  const t1 = t0 + 2000
  const video = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 7)])
  const hash = createHash('sha256').update(video).digest('hex')
  const send = async (disk: Disk, at: number) => {
    const upload = await disk.video_upload(at)
    await upload.write(video)
    await upload.keep(hash, at)
  }
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-linked-damage-')))
  try {
    const storage = session_storage(root)
    await send(storage.disk_board(a), t0)
    await send(storage.disk_board(b), t1)
    const blob = path.join(root, 'blobs', hash)
    const mirrorB = path.join(root, 'sessions', b, 'videos', hash)
    const damaged = Buffer.from(video)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(blob, damaged)

    const reopenedB = storage.disk_board(b)
    expect(reopenedB.video_info(hash)?.modified_ms).toBe(t1)
    expect(fs.readFileSync(mirrorB)).toEqual(video)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a second upload fits while the first is being kept', async () => {
  const { spyOn } = await import('bun:test')
  const { BoardRegistry } = await import('./board_registry')
  const { video_put_route } = await import('./http_video')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { videos_bytes_max } = await import('../shared/chat_video')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-keep-room-')))
  const time = new VirtualTime()
  const storage = session_storage(root)
  const clip = (seed: number, extra: number) =>
    Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(extra, seed)])
  const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const request = (bytes: Uint8Array) =>
    new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
      body: Buffer.from(bytes),
    })
  let session = ''
  let allowed = 0
  let paused = false
  let wrapped: Disk | undefined
  const env = {
    time,
    disk: disk_open(root),
    disk_board: (id: string) => {
      if (id !== session) return storage.disk_board(id)
      if (wrapped !== undefined) return wrapped
      const fresh = storage.disk_board(id)
      const files = fresh.video_files.bind(fresh)
      fresh.video_files = () => [...files(), {
        name: sha(clip(99, 1)),
        bytes: videos_bytes_max - 1012,
        modified_ms: time.now_ms(),
      }]
      wrapped = fresh
      return wrapped
    },
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => '0000000000000001',
  }
  const registry = BoardRegistry.open(env)
  const first = clip(31, 600), second = clip(32, 200)
  const utimes = fs.promises.utimes.bind(fs.promises)
  const spy = spyOn(fs.promises, 'utimes').mockImplementation(async (file, atime, mtime) => {
    if (!paused && String(file).endsWith('.part')) {
      paused = true
      allowed = (await video_put_route(request(second), registry, session,
        () => registry.members(session).length > 0)).status
    }
    return utimes(file, atime, mtime)
  })
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    session = linked.session.id
    const response = await video_put_route(
      request(first), registry, session, () => registry.members(session).length > 0,
    )
    expect(response.status).toBe(200)
    expect(allowed).toBe(200)
  } finally {
    spy.mockRestore()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a picture is kept where hard links are unavailable', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'blob-nolink-')))
  const real = fs.linkSync
  try {
    fs.linkSync = (() => {
      throw Object.assign(new Error('hard links are unavailable'), { code: 'EPERM' })
    }) as typeof fs.linkSync
    const bytes = Buffer.from('a picture kept without hard links')
    const hash = createHash('sha256').update(bytes).digest('hex')
    const disk = disk_open(root)
    expect(() => disk.picture_write(hash, bytes)).not.toThrow()
    expect(disk.picture_hashes()).toEqual([hash])
    expect(disk.picture_read(hash)).toEqual(new Uint8Array(bytes))
    const reopened = disk_open(root)
    expect(reopened.picture_read(hash)).toEqual(new Uint8Array(bytes))
    expect(fs.readFileSync(path.join(root, 'pictures', hash))).toEqual(bytes)
    expect(fs.readFileSync(path.join(root, 'blobs', hash))).toEqual(bytes)
  } finally {
    fs.linkSync = real
    fs.rmSync(root, { recursive: true, force: true })
  }
})
