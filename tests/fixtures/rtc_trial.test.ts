import { expect, test } from 'bun:test'
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { part_bytes_max } from '../../src/shared/line_parts'
import { child_start, RustPeer } from './rtc_trial'

// Drive each side of the pipe explicitly. No compiler, socket or real timer.
function fixture() {
  const pipe = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    pid: undefined,
  })
  const peer = new RustPeer(pipe as unknown as ReturnType<typeof spawn>)
  const heard: string[] = []
  peer.connectionStateChange.subscribe((name) => heard.push(name))
  peer.onDataChannel.subscribe((lane) => {
    heard.push(lane.label)
    lane.onMessage.subscribe((data) => heard.push(String(data.length)))
    lane.stateChanged.subscribe((state) => heard.push(state))
  })
  function end() {
    pipe.emit('exit', 0)
    pipe.emit('close', 0)
  }
  pipe.stdin.on('finish', end)
  return { peer, heard, end, receive: (b: Buffer) => pipe.stdout.emit('data', b) }
}

function frame(type: number, size = 0) {
  const bytes = Buffer.alloc(5 + size, 45)
  bytes[0] = type
  bytes.writeUInt32BE(size, 1)
  return bytes
}

const offer = { type: 'offer', sdp: 'fixture' } as const

test('every header split, joined frames, both lanes and exact data limit', async () => {
  const bytes = Buffer.concat([
    frame(0, 1), frame(3), frame(4), frame(1, part_bytes_max), frame(2, 1), frame(6), frame(5),
  ])
  for (const cut of [0, 1, 2, 3, 4, 5, 6, 12, 16, 20, 21, bytes.length - 1]) {
    const { peer, heard, receive } = fixture()
    await peer.setRemoteDescription(offer)
    const answer = peer.createAnswer()
    receive(bytes.subarray(0, cut))
    receive(bytes.subarray(cut))
    expect((await answer).sdp).toBe('-')
    expect(heard).toEqual(['board', 'live', String(part_bytes_max), '1', 'closed', 'closed'])
    await peer.close()
  }
})

test('malformed, early, duplicate and late frames retire the peer once', async () => {
  const bad = [
    frame(0, 1), frame(0), frame(3, 1), frame(7), frame(1, 1), frame(6),
    frame(2, part_bytes_max + 1).subarray(0, 5),
    Buffer.concat([frame(4), frame(4)]),
    Buffer.concat([frame(3), frame(5), frame(1, 1)]),
    Buffer.concat([frame(4), frame(2)]),
  ]
  for (const data of bad) {
    const { peer, heard, receive, end } = fixture()
    await peer.setRemoteDescription(offer)
    const answer = peer.createAnswer()
    receive(frame(0, 1))
    await answer
    receive(data)
    expect(heard.filter((s) => s === 'failed')).toHaveLength(1)
    const before = [...heard]
    receive(frame(3))
    end()
    await peer.close()
    expect(heard).toEqual(before)
  }
})

test('an unfinished answer settles once on exit or cancellation', async () => {
  for (const exit of [false, true]) {
    const { peer, receive, end } = fixture()
    await peer.setRemoteDescription(offer)
    const pending = peer.createAnswer()
    receive(frame(0, 21).subarray(0, 6))
    if (exit) end()
    else void peer.close()
    await expect(pending).rejects.toThrow()
    await peer.close()
  }
})

test('a concurrent answer request cannot replace its owner', async () => {
  const { peer, receive } = fixture()
  await peer.setRemoteDescription(offer)
  const first = peer.createAnswer()
  const second = peer.createAnswer()
  receive(frame(0, 1))
  await expect(second).rejects.toThrow()
  expect((await first).sdp).toBe('-')
  await peer.close()
})

test('the helper receives no environment credentials', () => {
  const capture = (_: string, __: string[], options: { env?: NodeJS.ProcessEnv }) => {
    expect(options.env).toEqual({})
  }
  child_start(capture as unknown as typeof spawn)
})
