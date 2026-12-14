import { expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { sync_message } from '../server/relay_carrier'
import { line_fixture, tick } from './direct_line_fixture'
import { SyncInbox, gzip_inflate } from './sync_inbox'

const notes = 'Drawing 🖍️ on page 滴. '.repeat(4000)

test('only a large drawing sent to a page that accepts gzip changes on the line', async () => {
  expect(sync_message(notes, false)).toBe(notes)
  expect(sync_message('stroke', true)).toBe('stroke')
  const sent = sync_message(notes, true)
  if (typeof sent === 'string') throw new Error('Large drawing sent uncompressed')
  expect(sent.byteLength).toBeLessThan(notes.length / 2)
  expect(await gzip_inflate(sent, 1_000_000)).toHaveProperty('text', notes)
  const length = Buffer.byteLength(notes)
  expect(await gzip_inflate(sent, length)).toHaveProperty('text', notes)
  expect(await gzip_inflate(sent, length - 1)).toHaveProperty('refused')
})

test('plain and compressed edits and a remote close arrive in order', async () => {
  const { line, lives, say, close_live } = line_fixture()
  const socket = line.socket('wss://paired.example/sync?session=a')
  const heard: string[] = []
  socket.onmessage = (event) => heard.push((event as MessageEvent).data)
  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve((event as CloseEvent).code)
  })
  await tick()
  const { id } = lives[0]!
  say(id, 'old host')
  say(id, gzipSync(notes))
  say(id, 'stroke')
  say(id, gzipSync('later'))
  close_live(id, 4001)
  expect(await closed).toBe(4001)
  expect(heard).toEqual(['old host', notes, 'stroke', 'later'])
  expect(line.streams_open).toBe(0)
  line.end()
})

test('bad compressed data closes just its socket and delivers no later patch', async () => {
  const { line, lives, say } = line_fixture()
  const socket = line.socket('wss://paired.example/sync')
  const heard: string[] = []
  socket.onmessage = () => heard.push('message')
  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve((event as CloseEvent).code)
  })
  await tick()
  say(lives[0]!.id, gzipSync(notes).subarray(0, 8))
  say(lives[0]!.id, 'stroke')
  expect(await closed).toBe(1006)
  expect(heard).toEqual([])
  expect(line.streams_open).toBe(0)
  expect(line.ended).toBe(false)
  line.end()
})

test('a local close during decompression discards pending messages', async () => {
  const heard: string[] = []
  const inbox = new SyncInbox((text) => heard.push(text), () => heard.push('failed'))
  const packed = gzipSync(notes)
  inbox.receive(packed)
  inbox.receive('stroke')
  inbox.stop()
  await gzip_inflate(packed, 1_000_000)
  expect(heard).toEqual([])
})

test('a board switch also cancels the in-flight decoder before it reads the drawing', async () => {
  const decode = new AbortController()
  const text = gzip_inflate(gzipSync(notes), 1_000_000, decode.signal)
  decode.abort(new Error('left board'))
  expect(await text).toHaveProperty('refused')
})
