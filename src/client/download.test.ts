import { expect, test } from 'bun:test'
import { artifact_name } from '../shared/artifact'
import { video_bytes_max } from '../shared/chat_video'
import { download_cancel, download_press, prepare, StorageUnavailable } from './download'
import type { Transfer } from './download'

const file = { name: 'Report.pdf', type: 'application/pdf', src: '/api/pdf', bytes: 5 }
const headers = { 'content-type': file.type, 'content-length': '5' }
const signal = new AbortController().signal
const progress = () => {}

test('the download cannot escape a path or disguise its extension', () => {
  const hash = '0'.repeat(64)
  expect(artifact_name('a/b/c.pdf', hash, 'pdf')).toBe('c.pdf')
  expect(artifact_name('..\\a.exe', hash, 'pdf')).toBe('a.pdf')
  expect(artifact_name(undefined, hash, 'png')).toBe('Yink-0000000000.png')
})

test('an oversized download or missing scratch space stops before fetching', async () => {
  let calls = 0
  const request = async () => {
    calls++
    return new Response('12345', { headers })
  }
  const save = { signal, progress, request }
  const over = { ...file, bytes: video_bytes_max + 1 }
  await expect(prepare(over, save)).rejects.toThrow('Invalid size')
  const large = { ...file, bytes: video_bytes_max }
  await expect(prepare(large, save)).rejects.toBeInstanceOf(StorageUnavailable)
  expect(calls).toBe(0)
})

test('a short or overlong body never becomes a download', async () => {
  for (const body of ['123', '123456']) {
    const request = async () => new Response(body, { headers })
    await expect(prepare(file, { signal, progress, request })).rejects.toThrow()
  }
})

test('cancelling while the computer is still sending stops the source', async () => {
  const controller = new AbortController()
  let cancelled = false
  const source = new ReadableStream<Uint8Array>({
    start: (sink) => sink.enqueue(Uint8Array.of(1)),
    cancel: () => { cancelled = true },
  })
  const request = async () => new Response(source, { headers })
  const save = { request, signal: controller.signal, progress: () => controller.abort() }
  await expect(prepare(file, save)).rejects.toThrow()
  expect(cancelled).toBe(true)
})

test('a transfer waits for another gesture or releases its file on cancellation', async () => {
  for (const action of ['cancel', 'save', 'leave']) {
    const owner: { state: Transfer } = { state: { kind: 'idle' } }
    let delivered = 0
    let discarded = 0
    let prepared = 0
    const device = {
      prepare: async () => {
        prepared++
        return { blob: new Blob(['hello']), discard: async () => { discarded++ } }
      },
      deliver: () => { delivered++ },
      allowed: () => false,
    }
    const show = (next: Transfer) => { owner.state = next }
    const press = () => download_press(file, owner.state, show, device)
    const loading = press()
    expect(owner.state.kind).toBe('loading')
    void press()
    if (action === 'leave') download_cancel(owner.state)
    await loading
    if (action !== 'leave') {
      expect(owner.state.kind).toBe('waiting')
      if (action === 'cancel') download_cancel(owner.state)
      else await press()
    }
    expect(prepared).toBe(1)
    expect(delivered).toBe(action === 'save' ? 1 : 0)
    expect(discarded).toBe(action === 'save' ? 0 : 1)
  }
})
