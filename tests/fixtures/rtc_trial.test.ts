import { time_real } from '../../src/shared/time'
import { DirectPeers } from '../../src/server/direct'
import { rust_rtc } from './rtc_trial'
import { expect, test } from 'bun:test'
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { part_bytes_max } from '../../src/shared/line_parts'
import { native_program, native_target } from '../../src/cli/board_process'
import { leave_ms_max, rtc_compatible } from '../../src/server/rtc'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { child_start, RustPeer } from './rtc_trial'

// Drive each side of the pipe explicitly. No compiler, socket or real timer.
function fixture() {
  const pipe = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    pid: undefined,
  })
  const peer = new RustPeer(pipe as unknown as ReturnType<typeof child_start>)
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
  return { peer, pipe, heard, end, receive: (b: Buffer) => pipe.stdout.emit('data', b) }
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

// Killed, the helper told its page nothing, and an iPhone held a dead line for 18 seconds at
// each restart of its computer (2026-12-24).
test('a peer that leaves lets its helper say so, for a moment; one closed is killed', async () => {
  for (const [how, slow] of [['leave', false], ['leave', true], ['close', false]] as const) {
    const { peer, pipe, receive, end } = fixture()
    const killed: [string, number][] = []
    const began_ms = performance.now()
    const kill = (signal: string) => {
      killed.push([signal, performance.now() - began_ms])
      end()
    }
    Object.assign(pipe, { pid: 1, exitCode: null, signalCode: null, kill })
    await peer.setRemoteDescription(offer)
    const answer = peer.createAnswer()
    receive(frame(0, 1))
    await answer
    // One stuck does not end with its input.
    if (slow) pipe.stdin.removeAllListeners('finish')
    await peer[how]()
    expect(pipe.stdin.writableEnded).toBe(true)
    expect(peer.connectionState).toBe('closed')
    expect(killed.map(([signal]) => signal)).toEqual(how === 'leave' && !slow ? [] : ['SIGTERM'])
    if (slow) expect(killed[0]![1]).toBeGreaterThanOrEqual(leave_ms_max - 5)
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
  child_start('/test', 'loopback', [], false, capture as unknown as typeof spawn)
})

test('pending writes count even with zero writableLength', async () => {
  const { peer, pipe, receive, heard } = fixture()
  await peer.setRemoteDescription(offer)
  const pending = peer.createAnswer()
  receive(frame(0, 1))
  await pending
  let next: ((error?: Error | null) => void) | undefined
  let writes = 0
  pipe.stdin.write = ((_: Buffer, cb: typeof next) => {
    writes++
    next = cb
    return false
  }) as typeof pipe.stdin.write
  const lane = Buffer.alloc(part_bytes_max)
  peer.onDataChannel.subscribe((channel) => {
    // At 512 parts the headers alone put the final part over the limit.
    for (let i = 0; i < 511; i++) channel.send(lane)
    expect(pipe.stdin.writableLength).toBe(0)
    next?.()
    channel.send(lane)
    expect(() => channel.send(lane)).toThrow()
  })
  receive(frame(3))
  expect(writes).toBe(512)
  expect(heard).toEqual(['failed'])
  await peer.close()
})

test('answer publishes host and reflexive candidates before mapping', async () => {
  const { peer, receive } = fixture()
  await peer.setRemoteDescription(offer)
  const pending = peer.createAnswer()
  const seen: unknown[] = []
  peer.onIceCandidate.subscribe((value) => seen.push(value))
  const host = 'candidate:1 1 udp 7 192.0.2.1 345 typ host'
  const other = 'candidate:2 1 udp 8 203.0.113.1 345 typ srflx raddr 192.0.2.1 rport 345'
  const lines = ['v=0', 'a=mid:data', 'a=' + host, 'a=' + other]
  const sdp = lines.join('\r\n') + '\r\n'
  const answer = frame(0, sdp.length)
  answer.write(sdp, 5)
  receive(answer)
  expect((await pending).sdp).toBe(sdp)
  expect(seen).toEqual([host, other].map((candidate) => ({
    candidate, sdpMid: 'data', sdpMLineIndex: 0,
  })))
  await peer.close()
})

test('only private installed executables for this machine can handle a board', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-native-'))
  try {
    const dir = path.join(root, 'lib', 'native', native_target)
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 })
    for (const name of ['rtc', 'png'] as const) {
      const file = path.join(dir, 'yink-' + name)
      expect(native_program(name, root)).toBeUndefined()
      fs.symlinkSync(process.execPath, file)
      expect(native_program(name, root)).toBeUndefined()
      fs.unlinkSync(file)
      fs.writeFileSync(file, '', { mode: 0o644 })
      expect(native_program(name, root)).toBeUndefined()
      fs.chmodSync(file, 0o777)
      expect(native_program(name, root)).toBeUndefined()
      fs.chmodSync(file, 0o755)
      expect(native_program(name, root)).toBe(fs.realpathSync(file))
      fs.chmodSync(dir, 0o775)
      expect(native_program(name, root)).toBeUndefined()
      fs.chmodSync(dir, 0o755)
    }
    const file = path.join(dir, 'yink-rtc')
    for (const [word, status] of [['1', 0], ['2', 0], ['1', 1]] as const) {
      fs.writeFileSync(file, '#!/bin/sh\necho yink-rtc-' + word + '\nexit ' + status + '\n')
      expect(rtc_compatible(file)).toBe(word === '1' && status === 0)
    }
    fs.unlinkSync(file)
    expect(rtc_compatible(file)).toBe(false)
  } finally {
    fs.rmSync(root, { force: true, recursive: true })
  }
}, 15_000)

test('native checks and builds resolve to tracked scripts', () => {
  const root = path.resolve(import.meta.dir, '../..')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  for (const name of ['native:check', 'build:native']) {
    const [shell, script] = manifest.scripts[name].split(' ')
    expect(shell).toBe('sh')
    expect(fs.statSync(path.join(root, script)).isFile()).toBe(true)
  }
})

test('direct-only service requires a clean probe exit, even with a matching version', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-rtc-'))
  const binary = path.join(root, 'peer')
  try {
    for (const status of [0, 1]) {
      fs.writeFileSync(binary, '#!/bin/sh\nif [ "$1" = --check ]; then echo yink-rtc-1; ' +
        'exit 0; fi\nexit ' + status + '\n', { mode: 0o755 })
      expect(rtc_compatible(binary)).toBe(true)
      const peers = new DirectPeers({
        time: time_real, paired: () => true, log: () => {},
        rtc: () => rust_rtc(binary, 'network', true),
      })
      try {
        expect(await peers.able()).toBe(status === 0)
      } finally {
        peers.stop()
      }
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true })
  }
}, 15_000)

test('a process without pipes can report its failed launch after construction', () => {
  for (const missing of ['stdin', 'stdout', 'both']) {
    const proc = Object.assign(new EventEmitter(), {
      stdin: missing === 'stdout' ? new PassThrough() : null,
      stdout: missing === 'stdin' ? new PassThrough() : null,
    })
    expect(() => new RustPeer(proc as unknown as ReturnType<typeof child_start>)).toThrow()
    expect(() => proc.emit('error', Error('no descriptors'))).not.toThrow()
    proc.emit('close', 1)
  }
})
