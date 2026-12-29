import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { video_unsent_ms_max } from '../shared/chat_video'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardVideos, video_admit } from './board_videos'
import { session_storage } from './storage'

test('a video kept while the wall clock jumps a day stays kept', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-keep-'))
  const session = '14e353d61400000b'
  const time = new VirtualTime()
  const disk = session_storage(root).disk_board(session)
  const videos = new BoardVideos(disk, time, () => new Set())
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const room = video_admit(session, videos, bytes.length)
  if (typeof room === 'string') throw new Error(room)
  try {
    const upload = await videos.upload()
    await upload.write(bytes)
    const keeping = videos.keep(upload, sha256)
    time.wall_step(video_unsent_ms_max + 1)
    await keeping
    expect(videos.kept_named(sha256)).not.toBeNull()
    expect(disk.video_info(sha256)?.modified_ms).toBe(time.now_ms())
  } finally {
    room()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a wall correction neither ages nor freezes a video before its day', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-clock-'))
  const session = '14e353d61400000b'
  const time = new VirtualTime()
  const disk = session_storage(root).disk_board(session)
  const videos = new BoardVideos(disk, time, () => new Set())
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const room = video_admit(session, videos, bytes.length)
  if (typeof room === 'string') throw new Error(room)
  try {
    const upload = await videos.upload()
    await upload.write(bytes)
    await videos.keep(upload, sha256)
    time.wall_step(video_unsent_ms_max + 1)
    expect(videos.sweep()).toBe(0)
    expect(disk.video_info(sha256)).not.toBeNull()
    const reopened_disk = session_storage(root).disk_board(session)
    const reopened = new BoardVideos(reopened_disk, time, () => new Set())
    expect(reopened.sweep()).toBe(0)
    expect(reopened.kept_named(sha256)).not.toBeNull()
    time.wall_step(-video_unsent_ms_max * 2)
    time.advance(video_unsent_ms_max + 1)
    expect(reopened.sweep()).toBe(1)
    expect(reopened_disk.video_info(sha256)).toBeNull()
  } finally {
    room()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('re-keeping a video on one board does not renew another board video', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-boards-'))
  const time = new VirtualTime()
  const storage = session_storage(root)
  const left = storage.disk_board('14e353d61400000b')
  const right = storage.disk_board('14e353d61400000c')
  const left_videos = new BoardVideos(left, time, () => new Set())
  const right_videos = new BoardVideos(right, time, () => new Set())
  const bytes = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 3)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const room_left = video_admit('14e353d61400000b', left_videos, bytes.length)
  const room_right = video_admit('14e353d61400000c', right_videos, bytes.length)
  if (typeof room_left !== 'function' || typeof room_right !== 'function') throw new Error('room')
  try {
    const right_upload = await right_videos.upload()
    await right_upload.write(bytes)
    await right_videos.keep(right_upload, sha256)
    time.advance(video_unsent_ms_max - 1000)
    const left_upload = await left_videos.upload()
    await left_upload.write(bytes)
    await left_videos.keep(left_upload, sha256)
    time.advance(1000)
    expect(right_videos.sweep()).toBe(1)
    expect(left_videos.sweep()).toBe(0)
    expect(right.video_info(sha256)).toBeNull()
    expect(left_videos.kept_named(sha256)).not.toBeNull()
  } finally {
    room_left()
    room_right()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('guest shapes do not name videos, PDFs or pictures for retention', async () => {
  const { shape_as_guest } = await import('../shared/multiplayer')
  const { videos_shown_named } = await import('./board_videos')
  const { pictures_named } = await import('./board_pictures')
  const video_hash = 'a'.repeat(64)
  const picture_hash = 'b'.repeat(64)
  const guest = { id: '0123456789abcdef', name: 'Guest' }
  const owner_video = {
    id: 'shape:owner-video', typeName: 'shape', type: 'video',
    props: { assetId: `asset:${video_hash}` }, meta: {},
  }
  const owner_pdf = {
    id: 'shape:owner-pdf', typeName: 'shape', type: 'geo',
    props: {}, meta: { pdf: video_hash },
  }
  const guest_video = shape_as_guest({
    id: 'shape:guest-video', typeName: 'shape', type: 'video',
    props: { assetId: `asset:${video_hash}` }, meta: {},
  }, guest)
  const guest_pdf = shape_as_guest({
    id: 'shape:guest-pdf', typeName: 'shape', type: 'geo',
    props: {}, meta: { pdf: video_hash },
  }, guest)
  const guest_minted = {
    id: 'shape:edit-guest-pdf', typeName: 'shape', type: 'geo',
    props: {}, meta: { pdf: video_hash, guest },
  }
  const owner_picture = {
    id: 'shape:owner-picture', typeName: 'shape', type: 'image',
    props: { assetId: `asset:${picture_hash}` }, meta: {},
  }
  const guest_picture = shape_as_guest({
    id: 'shape:guest-picture', typeName: 'shape', type: 'image',
    props: { assetId: `asset:${picture_hash}` }, meta: {},
  }, guest)
  expect(videos_shown_named([owner_video, owner_pdf]).has(video_hash)).toBe(true)
  expect(videos_shown_named([guest_video, guest_pdf, guest_minted]).has(video_hash)).toBe(false)
  expect(pictures_named([owner_picture]).has(picture_hash)).toBe(true)
  expect(pictures_named([guest_picture]).has(picture_hash)).toBe(false)
})
