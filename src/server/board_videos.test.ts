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
