import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { page_beside, page_opening, pages_listed } from '../src/client/board_pages'
import { StagedSocket, clock_unreached, turns_before_rest } from '../src/client/staged_socket'
import { BoardEvents } from '../src/server/board_events'
import { BoardVideos } from '../src/server/board_videos'
import type { VideoUpload } from '../src/server/storage'
import { video_unsent_ms_max } from '../src/shared/chat_video'
import type { Time } from '../src/shared/time'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { compare, type Machine } from './edges'

// A deterministic scheduler, store visibility and transport. One Turn advances
// through the initial paint delay if necessary, then asks for one batch.
function opening(): Machine {
  type Socket = ConstructorParameters<typeof StagedSocket>[0]
  let receive: (message: object) => void
  let offline: () => void
  let next: (() => void) | null = null
  let arrived = 0
  let told = 0
  let hurry = false
  let stored = false
  let whole = true
  let phase = 'online'
  let full = false
  let waits = 0
  const inner: Socket = {
    connectionStatus: 'online',
    onReceiveMessage(fn) { receive = fn; return () => {} },
    onStatusChange(fn) { offline = () => fn({ status: 'offline' }); return () => {} },
    sendMessage(message) { full = (message as { lastServerClock: number }).lastServerClock === clock_unreached },
    restart() { phase = 'offline'; waits = 0; offline() },
    close() {},
  }
  const socket = new StagedSocket(inner, (fn) => {
    next = fn
    return () => { next = null }
  }, { set: (value) => { whole = value } })
  socket.watch((id) => stored && id === 'shape:3')
  socket.onReceiveMessage((message) => {
    if (!('data' in message)) return
    for (const item of message.data as { diff: object }[]) {
      assert.deepEqual(Object.keys(item.diff), ['shape:' + (++told)])
    }
  })
  const connect = { type: 'connect', hydrationType: 'wipe_all', serverClock: 1 }
  receive!({ ...connect, parts: 3 })
  return {
    read: () => ({ arrived, told, hurry, stored, whole, phase, full, waits }),
    close: () => socket.close(),
    actions: {
      Part() {
        const part = arrived++
        receive({ type: 'custom', data: { part, diff: { ['shape:' + arrived]: {} } } })
        waits = 0
      },
      Turn() {
        if (whole) return
        const before = told
        for (let i = 0; i <= turns_before_rest; i++) {
          next!()
          if (before === arrived || told !== before) break
        }
        if (told !== before || whole) waits = 0
      },
      Wait() {
        for (let i = 0; i < 301 && phase === 'online'; i++) next!()
        if (phase === 'online') waits = 1
      },
      Switch() { hurry = true; socket.finish() },
      Apply() { stored = true },
      Loss() { phase = 'offline'; waits = 0; offline(); assert.equal(next, null) },
      Connect() {
        phase = 'connecting'
        socket.sendMessage({ type: 'connect', lastServerClock: 1 })
      },
      Replace() {
        phase = 'replaced'
        receive(connect)
        arrived = told = 3
        stored = true
        waits = 0
      },
      Rest() {},
    },
  }
}

function media(): Machine {
  const disk = new SimulatedDisk()
  let journal = BoardEvents.open(disk)
  let now = 0
  let old = false
  let shown = false
  let upload: VideoUpload
  const bytes = Buffer.from([26, 69, 223, 163, ...Array(32).fill(0)])
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const video = { session: 'default', type: 'video/webm', bytes: bytes.length, sha256 } as const
  const canvas = () => new Set(shown ? [sha256] : [])
  journal.videos_shown_by(canvas)
  const named = () => new Set([...journal.videos_open(), ...canvas()])
  const videos = new BoardVideos(disk, { now_ms: () => now } as Time, named)
  const owners = new Map<number, string>()
  function open(slot: number) {
    if (owners.has(slot)) return
    const id = String(journal.chat().events.length + 1).padStart(36, '0')
    const request_id = '00000000-0000-7000-8000-' + id.slice(-12)
    const request = { request_id, text: 'watch', include_sketch: false, video }
    const result = journal.queue('sketch_notify', sha256.slice(0, 16), now, id, request)
    assert(typeof result === 'object')
    owners.set(slot, id)
  }
  function stop(slot: number) {
    assert(typeof journal.stop(owners.get(slot)!, now) === 'object')
    owners.delete(slot)
  }
  return {
    read() {
      const file = disk.video_info(sha256) ? 'ready' : disk.video_files().length ? 'partial' : 'missing'
      const live = journal.outstanding().map((entry) => entry.id).sort()
      assert.deepEqual(live, [...owners.values()].sort())
      return { file, owners: [...owners.keys()].sort(), shown, old, ack: videos.kept(video) }
    },
    actions: {
      async Start() {
        upload = await disk.video_upload(now)
        await upload.write(bytes)
        old = false
      },
      async Finish() { await upload.keep(sha256, now); old = false },
      Show() { shown = !shown },
      'Open(1)': () => open(1),
      'Open(2)': () => open(2),
      'Close(1)': () => stop(1),
      'Close(2)': () => stop(2),
      Wait() { now += video_unsent_ms_max; old = true },
      Sweep: () => videos.sweep(),
      Crash() {
        journal = BoardEvents.open(disk)
        journal.videos_shown_by(canvas)
      },
    },
  }
}

// Check real device opening and deletion choices for every distinct pad of
// up to four pages, across live and missing remembered ids.
for (let mask = 1; mask < 16; mask++) {
  const ids = ['1','2','3','4'].filter((_, i) => mask & (1 << i))
  const pages = pages_listed(ids.map((id) => ({ id, index: id })).reverse(), null)
  for (const id of ['1','2','3','4']) {
    const at = ids.indexOf(id)
    assert.equal(page_opening(pages, id), at < 0 ? ids.at(-1) : id)
    assert.equal(page_beside(pages, id), at < 0 ? null : ids[at - 1] ?? ids[at + 1] ?? null)
  }
}
console.log('Page navigation matched 60 remembered-page choices')
await compare('Opening', opening)
await compare('Media', media)
