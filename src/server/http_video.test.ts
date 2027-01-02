import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../shared/time'
import { BoardRegistry, type RegistryEnvironment } from './board_registry'
import { video_put_route } from './http_video'
import { disk_open, session_storage, type Disk } from './storage'

test('a video whose board is deleted while kept is refused as unlinked', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-delete-'))
  const storage = session_storage(root)
  const started = Promise.withResolvers<void>()
  const allowed = Promise.withResolvers<void>()
  let target = ''
  let next_id = 0
  const wrap = (id: string, disk: Disk): Disk => ({
    ...disk,
    async video_upload(now_ms) {
      const upload = await disk.video_upload(now_ms)
      if (id !== target) return upload
      return {
        write: (chunk: Uint8Array) => upload.write(chunk),
        async keep(hash: string, kept_ms: number, signal?: AbortSignal) {
          started.resolve()
          await allowed.promise
          return upload.keep(hash, kept_ms, signal)
        },
        discard: () => upload.discard(),
      }
    },
  })
  const env: RegistryEnvironment = {
    time: time_real,
    disk: disk_open(root),
    disk_board: (id) => wrap(id, storage.disk_board(id)),
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    target = session
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const request = new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
      body: bytes,
    })
    const current = () => registry.members(session).length > 0
    const answer = video_put_route(request, registry, session, current)
    await started.promise
    expect(registry.remove(session)).toBe('removed')
    allowed.resolve()
    const response = await answer.catch(() => null)
    expect(response?.status).toBe(403)
    expect(await response?.json()).toMatchObject({ code: 'not_linked' })
  } finally {
    allowed.resolve()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a board deleted after its video is kept refuses as unlinked', async () => {
  const { spyOn } = await import('bun:test')
  const { AssertionError } = await import('../shared/assert')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-kept-delete-'))
  const storage = session_storage(root)
  let next_id = 0
  const env: RegistryEnvironment = {
    time: time_real,
    disk: disk_open(root),
    disk_board: (id) => storage.disk_board(id),
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error(lookup.kind)
    const videos = lookup.board.videos
    const real = videos.kept.bind(videos)
    const fault = spyOn(videos, 'kept').mockImplementation((video) => {
      fault.mockRestore()
      expect(registry.remove(session)).toBe('removed')
      return real(video)
    })
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const request = new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
      body: bytes,
    })
    const current = () => registry.members(session).length > 0
    const answer = await video_put_route(request, registry, session, current)
      .catch((error: unknown) => error as Response)
    expect(answer).not.toBeInstanceOf(AssertionError)
    expect(answer.status).toBe(403)
    expect(await answer.json()).toMatchObject({ code: 'not_linked' })
  } finally {
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

const quota_clip = (seed: number, extra: number) =>
  Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(extra, seed)])

const quota_request = (session: string, bytes: Uint8Array) =>
  new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
    body: Buffer.from(bytes),
  })

function quota_env(
  root: string, time: RegistryEnvironment['time'], storage: ReturnType<typeof session_storage>,
  disks: Map<string, Disk>,
): RegistryEnvironment {
  let next_id = 0
  return {
    time,
    disk: disk_open(root),
    disk_board: (id) => {
      let disk = disks.get(id)
      if (disk === undefined) {
        disk = storage.disk_board(id)
        disks.set(id, disk)
      }
      return disk
    },
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
}

test('a provisional re-upload after its video is let go stays within the board bound', async () => {
  const { spyOn } = await import('bun:test')
  const { createHash } = await import('node:crypto')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { videos_bytes_max } = await import('../shared/chat_video')
  const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-quota-')))
  const time = new VirtualTime()
  const storage = session_storage(root)
  const disks = new Map<string, Disk>()
  const registry = BoardRegistry.open(quota_env(root, time, storage, disks))
  const body = quota_clip(21, 256)
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error(lookup.kind)
    const board = lookup.board
    const disk = disks.get(session)!
    const now = time.now_ms()
    const first = await disk.video_upload(now - 1000)
    await first.write(body)
    await first.keep(sha(body), now - 1000)
    const event = board.queue_event(null, {
      include_sketch: false,
      request_id: '00000000-0000-7100-8000-000000000001',
      video: { session, type: 'video/mp4', bytes: body.length, sha256: sha(body) },
    })
    if (typeof event === 'string') throw new Error(event)
    const files = disk.video_files.bind(disk)
    disk.video_files = () => [...files(), {
      name: sha(quota_clip(99, 1)), bytes: videos_bytes_max - body.length, modified_ms: now,
    }]
    const mirror = path.join(root, 'sessions', session, 'videos', sha(body))
    let renamed = false
    let started = false
    let second_status = 0
    const rename = fs.promises.rename.bind(fs.promises)
    const link = fs.promises.link.bind(fs.promises)
    const current = () => registry.members(session).length > 0
    const rename_spy = spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (!renamed && String(to) === mirror) {
        renamed = true
        board.event_stop(event.id)
      }
      return rename(from, to)
    })
    const link_spy = spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
      if (renamed && !started && String(from) === mirror) {
        started = true
        const answer = await video_put_route(quota_request(session, quota_clip(22, 100)),
          registry, session, current)
        second_status = answer.status
      }
      return link(from, to)
    })
    try {
      await video_put_route(quota_request(session, body), registry, session, current)
      expect(second_status).toBe(507)
      expect(board.videos.bytes_kept()).toBeLessThanOrEqual(videos_bytes_max)
    } finally {
      rename_spy.mockRestore()
      link_spy.mockRestore()
    }
  } finally {
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a video kept while the board is reassigned answers unconfirmed, not a refusal', async () => {
  const key = 'a'.repeat(64)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-reassign-')))
  const storage = session_storage(root)
  let next_id = 0
  const hook: { run: (() => void) | null } = { run: null }
  const wrap = (disk: Disk): Disk => ({
    ...disk,
    async video_upload(now_ms) {
      const upload = await disk.video_upload(now_ms)
      return {
        write: (chunk: Uint8Array) => upload.write(chunk),
        async keep(hash: string, kept_ms: number, signal?: AbortSignal) {
          await upload.keep(hash, kept_ms, signal)
          const run = hook.run
          hook.run = null
          run?.()
        },
        discard: () => upload.discard(),
      }
    },
  })
  const env: RegistryEnvironment = {
    time: time_real,
    disk: disk_open(root),
    disk_board: (id) => wrap(storage.disk_board(id)),
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from(key))
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const term = registry.host_term(session)
    const current = () =>
      registry.members(session).length > 0 && registry.host_term(session) === term
    hook.run = () => {
      const plan = registry.inspect_deliveries(key, session, 'other')
      if (plan === null) throw new Error('no plan')
      const attached = registry.attach(key, session, 'other', {
        ...plan.public, interrupt: null,
      })
      if (attached !== 'attached') throw new Error(attached)
    }
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const response = await video_put_route(
      quota_request(session, bytes), registry, session, current,
    )
    expect(response.status).toBe(503)
  } finally {
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a video upload ended while it was kept leaves no partial on the board', async () => {
  const { grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const { video_part_pattern } = await import('./storage')
  const key = 'a'.repeat(64)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-abort-')))
  const storage = session_storage(root)
  let next_id = 0
  const grant = grant_open({ kind: 'agent', id: 'cli', time: time_real })
  const env: RegistryEnvironment = {
    time: time_real,
    disk: disk_open(root),
    disk_board: (id) => {
      const disk = storage.disk_board(id)
      return {
        ...disk,
        async video_upload(now_ms: number) {
          const upload = await disk.video_upload(now_ms)
          return {
            write: (chunk: Uint8Array) => upload.write(chunk),
            async keep(hash: string, kept_ms: number, signal?: AbortSignal) {
              grant.end()
              await upload.keep(hash, kept_ms, signal)
            },
            discard: () => upload.discard(),
          }
        },
      }
    },
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from(key))
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const request = new Request(
      `http://localhost/api/whiteboard/video?session=${session}`,
      { method: 'POST', headers: { 'content-type': 'video/mp4',
        'content-length': String(bytes.length) }, body: Buffer.from(bytes),
        signal: grant.signal },
    )
    body_admit(request, () => true, grant)
    const response = await video_put_route(request, registry, session, () => true)
    expect(response.status).toBe(403)
    const files = storage.disk_board(session).video_files()
      .filter((one) => video_part_pattern.test(one.name))
    expect(files).toHaveLength(0)
  } finally {
    grant.end()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('stopping a naming request during a re-upload without hard links', async () => {
  const { spyOn } = await import('bun:test')
  const { createHash } = await import('node:crypto')
  const { AssertionError } = await import('../shared/assert')
  const { blob_files } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-stop-')))
  const storage = session_storage(root)
  let next_id = 0
  const env: RegistryEnvironment = {
    time: time_real,
    disk: disk_open(root),
    disk_board: (id) => storage.disk_board(id),
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  const link = spyOn(blob_files, 'link_async').mockImplementation(async () => {
    throw Object.assign(new Error('hard links are unavailable'), { code: 'EPERM' })
  })
  let rename: ReturnType<typeof spyOn> | undefined
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const clip = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
    const request = () => new Request(`http://localhost/api/whiteboard/video?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'video/mp4', 'content-length': String(clip.length) },
      body: Buffer.from(clip),
    })
    const current = () => registry.members(session).length > 0
    const first = await video_put_route(request(), registry, session, current)
    expect(first.status).toBe(200)
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error(lookup.kind)
    const { board } = lookup
    const digest = sha(clip)
    const event = board.queue_event(null, {
      include_sketch: false,
      request_id: '00000000-0000-7100-8000-000000000001',
      video: { session, type: 'video/mp4', bytes: clip.length, sha256: digest },
    })
    if (typeof event === 'string') throw new Error(event)
    const mirror = path.join(root, 'sessions', session, 'videos', digest)
    const rename_async = blob_files.rename_async
    let armed = true
    rename = spyOn(blob_files, 'rename_async').mockImplementation(async (from, to) => {
      const result = await rename_async(from, to)
      if (armed && String(to) === mirror) {
        armed = false
        expect(board.event_stop(event.id)).toMatchObject({ stopped: true })
      }
      return result
    })
    const answer = await video_put_route(request(), registry, session, current)
      .catch((error: unknown) => error)
    expect(answer).not.toBeInstanceOf(AssertionError)
  } finally {
    rename?.mockRestore()
    link.mockRestore()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a video committed before access ends answers unconfirmed', async () => {
  const { grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const key = 'a'.repeat(64)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-after-keep-')))
  const storage = session_storage(root)
  let next_id = 0
  const grant = grant_open({ kind: 'agent', id: 'cli', time: time_real })
  const env: RegistryEnvironment = {
    time: time_real,
    disk: disk_open(root),
    disk_board: (id) => {
      const disk = storage.disk_board(id)
      return {
        ...disk,
        async video_upload(now_ms: number) {
          const upload = await disk.video_upload(now_ms)
          return {
            write: (chunk: Uint8Array) => upload.write(chunk),
            async keep(hash: string, kept_ms: number, signal?: AbortSignal) {
              await upload.keep(hash, kept_ms, signal)
              grant.end()
            },
            discard: () => upload.discard(),
          }
        },
      }
    },
    disk_remove: storage.disk_remove,
    disk_exists: storage.disk_exists,
    disk_unlisted_remove: storage.disk_unlisted_remove,
    root_unused: storage.root_unused,
    id_create: () => (++next_id).toString(16).padStart(16, '0'),
  }
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from(key))
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
    const request = new Request(
      `http://localhost/api/whiteboard/video?session=${session}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'video/mp4', 'content-length': String(bytes.byteLength),
        },
        body: bytes,
        signal: grant.signal,
      },
    )
    body_admit(request, () => true, grant)
    const response = await video_put_route(request, registry, session, () => true)
    expect(response.status).toBe(503)
  } finally {
    grant.end()
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
