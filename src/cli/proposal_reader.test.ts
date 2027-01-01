import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { proposal_size_bytes_max } from '../shared/constants'
import { chunks_read_bounded, file_read_bounded, stream_read_bounded } from './proposal_reader'

const directories: string[] = []
const limit = proposal_size_bytes_max

function directory_create(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-proposal-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

function source_counting(total: number, chunk: number) {
  const taken = { bytes_count: 0, calls_count: 0 }
  const fill = (target: Uint8Array, offset: number): number => {
    taken.calls_count += 1
    const added = Math.min(chunk, total - taken.bytes_count, target.byteLength - offset)
    target.fill(0x20, offset, offset + added)
    taken.bytes_count += added
    return added
  }
  return { taken, fill }
}

test('a source at the limit is read whole, and one byte more is refused', () => {
  const exact = source_counting(64, 10)
  const read = chunks_read_bounded(exact.fill, 64)
  expect(read.kind).toBe('read')
  expect(read.kind === 'read' ? read.bytes.byteLength : -1).toBe(64)

  const over = source_counting(65, 10)
  expect(chunks_read_bounded(over.fill, 64)).toEqual({ kind: 'too_large' })
  expect(over.taken.bytes_count).toBe(65)

  const empty = source_counting(0, 10)
  const nothing = chunks_read_bounded(empty.fill, 64)
  expect(nothing.kind === 'read' ? nothing.bytes.byteLength : -1).toBe(0)
})

test('a source that never ends, like a growing file, is cut off one byte past the limit', () => {
  const endless = source_counting(Number.MAX_SAFE_INTEGER, 4096)
  expect(chunks_read_bounded(endless.fill, limit)).toEqual({ kind: 'too_large' })
  expect(endless.taken.bytes_count).toBe(limit + 1)
  expect(endless.taken.calls_count).toBe(Math.ceil((limit + 1) / 4096))

  const trickle = source_counting(Number.MAX_SAFE_INTEGER, 1)
  expect(chunks_read_bounded(trickle.fill, 1000)).toEqual({ kind: 'too_large' })
  expect(trickle.taken.calls_count).toBe(1001)
})

test('a file is read up to the limit, and a larger one is refused by its size alone', () => {
  const directory = directory_create()
  const small = path.join(directory, 'small.json')
  fs.writeFileSync(small, '{"a":1}')
  const read = file_read_bounded(small, limit)
  expect(read.kind === 'read' ? new TextDecoder().decode(read.bytes) : null).toBe('{"a":1}')

  const exact = path.join(directory, 'exact.json')
  fs.writeFileSync(exact, new Uint8Array(limit).fill(0x20))
  const whole = file_read_bounded(exact, limit)
  expect(whole.kind === 'read' ? whole.bytes.byteLength : -1).toBe(limit)

  const over = path.join(directory, 'over.json')
  fs.writeFileSync(over, new Uint8Array(limit + 1).fill(0x20))
  expect(file_read_bounded(over, limit)).toEqual({ kind: 'too_large' })

  const huge = path.join(directory, 'huge.json')
  fs.writeFileSync(huge, '')
  fs.truncateSync(huge, 1024 * 1024 * 1024)
  const started_ms = performance.now()
  expect(file_read_bounded(huge, limit)).toEqual({ kind: 'too_large' })
  expect(performance.now() - started_ms).toBeLessThan(1000)
})

test('what is not a regular file is refused without being read', () => {
  const directory = directory_create()
  expect(file_read_bounded(path.join(directory, 'missing.json'), limit)).toEqual({
    kind: 'unreadable',
  })
  expect(file_read_bounded(directory, limit)).toEqual({ kind: 'unreadable' })

  if (fs.existsSync('/dev/zero')) {
    expect(file_read_bounded('/dev/zero', limit)).toEqual({ kind: 'unreadable' })
  }

  const pipe = path.join(directory, 'pipe')
  const made = Bun.spawnSync(['mkfifo', pipe])

  if (made.exitCode === 0) {
    const started_ms = performance.now()
    expect(file_read_bounded(pipe, limit)).toEqual({ kind: 'unreadable' })
    expect(performance.now() - started_ms).toBeLessThan(1000)
  }
})

function stream_endless(chunk: number) {
  const sent = { bytes_count: 0, cancelled: false }
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        sent.bytes_count += chunk
        controller.enqueue(new Uint8Array(chunk).fill(0x20))
      },
      cancel() {
        sent.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  return { sent, stream }
}

test('a stream left open is refused and cancelled as soon as it passes the limit', async () => {
  const chunk = 64 * 1024
  const { sent, stream } = stream_endless(chunk)
  expect(await stream_read_bounded(stream, limit)).toEqual({ kind: 'too_large' })
  expect(sent.cancelled).toBe(true)

  expect(sent.bytes_count).toBeGreaterThan(limit)
  expect(sent.bytes_count).toBeLessThanOrEqual(limit + chunk)

  const big = stream_endless(3 * 1024 * 1024)
  expect(await stream_read_bounded(big.stream, limit)).toEqual({ kind: 'too_large' })
  expect(big.sent.bytes_count).toBe(3 * 1024 * 1024)
  expect(big.sent.cancelled).toBe(true)
})

test('a stream within the limit is read whole, in order', async () => {
  const parts = ['{"shapes"', ':', '[]}']
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part))

      controller.close()
    },
  })
  const read = await stream_read_bounded(stream, limit)
  expect(read.kind === 'read' ? new TextDecoder().decode(read.bytes) : null).toBe(parts.join(''))

  const exact = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(100))
      controller.close()
    },
  })
  const whole = await stream_read_bounded(exact, 100)
  expect(whole.kind === 'read' ? whole.bytes.byteLength : -1).toBe(100)
})

test('a stream that fails, or sends nothing forever, is unreadable in bounded work', async () => {
  const failing = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error('the pipe broke'))
    },
  })
  expect(await stream_read_bounded(failing, limit)).toEqual({ kind: 'unreadable' })

  const pulls = { count: 0, cancelled: false }
  const idle = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls.count += 1
        controller.enqueue(new Uint8Array(0))
      },
      cancel() {
        pulls.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  expect(await stream_read_bounded(idle, 16)).toEqual({ kind: 'unreadable' })
  expect(pulls.cancelled).toBe(true)
  expect(pulls.count).toBeLessThanOrEqual(16 + 3)
})

test('a file with a second name or link is refused', () => {
  const directory = directory_create()
  const secret = path.join(directory, '.env')
  fs.writeFileSync(secret, 'TOKEN=secret')
  const second = path.join(directory, 'notes.txt')
  fs.linkSync(secret, second)
  expect(file_read_bounded(second, limit)).toEqual({ kind: 'unreadable' })
  const link = path.join(directory, 'link.json')
  fs.symlinkSync(secret, link)
  expect(file_read_bounded(link, limit)).toEqual({ kind: 'unreadable' })
  const plain = path.join(directory, 'plain.json')
  fs.writeFileSync(plain, '{"a":1}')
  const read = file_read_bounded(plain, limit)
  expect(read.kind === 'read' ? new TextDecoder().decode(read.bytes) : null).toBe('{"a":1}')
})

test('linked PDFs and videos are refused before reaching the board', async () => {
  const directory = directory_create()
  const { createServer } = await import('node:http')
  const { native_picture_or_video } = await import('./native_video')
  const binding = { session: '0123456789abcdef', owner: 'agent', token: 'a'.repeat(64) }
  const options = (file: string) => ({ file, page: 'page:page' }) as never
  const requests: { path: string; length: number; bytes: number }[] = []
  const server = createServer((req, res) => {
    const length = Number(req.headers['content-length'])
    const pathname = new URL(req.url!, 'http://127.0.0.1').pathname
    let bytes = 0
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
    })
    req.on('end', () => {
      requests.push({ path: pathname, length, bytes })
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 'refused', message: 'No.' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  try {
    const pdf_file = path.join(directory, 'private.pdf')
    fs.writeFileSync(pdf_file, '%PDF-1.7\n1 0 obj\nendobj\n%%EOF\n')
    const pdf_link = path.join(directory, 'shown.pdf')
    fs.symlinkSync(pdf_file, pdf_link)
    const video_file = path.join(directory, 'private.mp4')
    const video = Buffer.alloc(70 * 1024)
    video.write('ftyp', 4, 'ascii')
    video.write('isom', 8, 'ascii')
    fs.writeFileSync(video_file, video)
    const video_link = path.join(directory, 'shown.mp4')
    fs.symlinkSync(video_file, video_link)

    for (const file of [pdf_link, video_link]) {
      const outcome = await native_picture_or_video(port, binding as never, options(file))
      expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    expect(requests).toEqual([])

    const pdf = await native_picture_or_video(port, binding as never, options(pdf_file))
    expect(pdf).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
    const clip = await native_picture_or_video(port, binding as never, options(video_file))
    expect(clip).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
    const pdf_bytes = fs.statSync(pdf_file).size
    expect(requests).toEqual([
      { path: '/api/whiteboard/pdf', length: pdf_bytes, bytes: pdf_bytes },
      { path: '/api/whiteboard/video', length: video.length, bytes: video.length },
    ])

    const pdf_hard = path.join(directory, 'hard.pdf')
    fs.linkSync(pdf_file, pdf_hard)
    const video_hard = path.join(directory, 'hard.mp4')
    fs.linkSync(video_file, video_hard)
    for (const file of [pdf_hard, video_hard]) {
      const outcome = await native_picture_or_video(port, binding as never, options(file))
      expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    expect(requests).toHaveLength(2)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
