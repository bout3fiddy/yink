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
