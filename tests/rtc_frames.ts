// bun tests/rtc_frames.ts. Compare the actual Rust pipe with the browser's part codec.
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import {
  PartsJoiner, line_ping, line_pong, line_word, part_bytes_max, parts_cut, whole_bytes_max,
} from '../src/shared/line_parts'
import { frame, frame_encode } from '../src/shared/relay_frames'

const crate = resolve(import.meta.dir, 'fixtures/rtc_trial')
const target = resolve(process.env.CARGO_TARGET_DIR ?? resolve(crate, 'target'))
for (const command of ['test', 'build']) {
  execFileSync('cargo', [
    command, '--locked', '--example', 'frames', '--target-dir', target,
  ], { cwd: crate, stdio: 'inherit' })
}
const driver = resolve(target, 'debug/examples/frames')
type Mode = 'cut' | 'join'
type Lane = 1 | 2
let checks = 0

function pipe(lane: Lane, bytes: Uint8Array) {
  const head = Buffer.alloc(5)
  head[0] = lane
  head.writeUInt32BE(bytes.length, 1)
  return Buffer.concat([head, bytes])
}

function check(mode: Mode, input: Buffer, expected: Buffer | null) {
  const run = spawnSync(driver, [mode], {
    input, env: {}, timeout: 5000, maxBuffer: 8 * 1024 * 1024,
  })
  if (run.error) throw run.error
  const label = `${mode} check ${++checks}`
  assert.equal(run.status, expected === null ? 1 : 0, label)
  assert(run.stdout.equals(expected ?? Buffer.alloc(0)), label)
}

function sizes() {
  const step = part_bytes_max - 1
  const cases = [5, 6, whole_bytes_max - 1, whole_bytes_max]
  for (let at = step; at < whole_bytes_max; at += step) cases.push(at - 1, at, at + 1)
  return cases
}

// A repeatable body, different on each lane and across piece boundaries.
function message(length: number, id: number) {
  if (length === 5) return frame_encode({ type: frame.end, id })
  let word = id
  const bytes = Uint8Array.from({ length: length - 5 }, () => {
    word = (Math.imul(word, 1664525) + 1013904223) >>> 0
    return word >>> 24
  })
  return frame_encode({ type: frame.body, id, bytes })
}

function differential() {
  const frames: Buffer[] = []
  const parts: Buffer[] = []
  const received: Buffer[] = []
  const joined: Buffer[] = []
  const joiners = { 1: new PartsJoiner(), 2: new PartsJoiner() }
  function hear(lane: Lane, part: Uint8Array) {
    received.push(pipe(lane, part))
    const body = line_word(part) === 'ping' ? part : joiners[lane].take(part)
    if (body === null) return
    assert(body instanceof Uint8Array && (body === line_ping || body.length >= 5))
    joined.push(pipe(lane, body))
  }
  for (const size of sizes()) {
    const board = message(size, 1)
    const live = message(size, 2)
    const a = parts_cut(board)
    const b = parts_cut(live)
    frames.push(pipe(1, board), pipe(2, live), pipe(1, line_pong))
    parts.push(...a.map(p => pipe(1, p)), ...b.map(p => pipe(2, p)), pipe(1, line_pong))
    for (let i = 0; i < a.length; i++) {
      hear(1, a[i]!)
      hear(2, line_ping)
      hear(2, b[i]!)
      hear(1, line_ping)
    }
    // The browser may fragment at any byte, even inside the relay header.
    hear(1, Uint8Array.of(1, board[0]!))
    for (const part of parts_cut(board.subarray(1))) hear(1, part)
  }
  check('cut', Buffer.concat(frames), Buffer.concat(parts))
  check('join', Buffer.concat(received), Buffer.concat(joined))
  return frames.length
}

function mutations() {
  const body = message(5, 1)
  const part = parts_cut(body)[0]!
  for (const mode of ['join', 'cut'] as const) {
    const source = pipe(1, mode === 'join' ? part : body)
    for (let end = 1; end < source.length; end++) check(mode, source.subarray(0, end), null)
    for (let index = 0; index < source.length; index++) {
      for (let bit = 1; bit <= 128; bit *= 2) {
        const mutated = Buffer.from(source)
        mutated[index] = mutated[index]! ^ bit
        if (index < 5) {
          // A shorter declared part might be valid on its own. Only grow the declaration.
          if (index === 0 || mutated[index]! > source[index]!) check(mode, mutated, null)
        } else if (mode === 'cut') {
          check(mode, mutated, pipe(1, parts_cut(mutated.subarray(5))[0]!))
        } else {
          const result = new PartsJoiner().take(mutated.subarray(5))
          if (result === null) check(mode, mutated, Buffer.alloc(0))
          else check(mode, mutated, result instanceof Uint8Array ? pipe(1, result) : null)
        }
      }
    }
  }
  check('join', pipe(2, line_pong), null)
  check('cut', pipe(2, line_ping), null)
}

const count = differential()
mutations()
console.log(`Matched ${count} outgoing messages and interleaved parts across ${checks} pipe checks`)
