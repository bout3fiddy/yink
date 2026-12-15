// On demand. Require actual Rust replies, so silent fallback cannot make an experiment pass.
import './reply'
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { deflateSync, inflateSync } from 'node:zlib'
import { PictureCopies } from '../../src/server/picture_copies'
import { picture_native, picture_reply, type Scale } from '../../src/server/picture_native'
import { png_decode, png_scale } from '../../src/server/png_scale'
import { picture_bytes_max } from '../../src/shared/board_picture'
import { png_write, screen_quarters } from '../../tests/picture_file'

const binary = import.meta.dir + '/target/release/yink-png'
const native = picture_native(binary, 0)
const seed = Number(process.env.SEED ?? 71)
const count = Number(process.env.CASES ?? 128)
assert(Number.isInteger(count) && count > 0 && count <= 10000)
assert(Number.isSafeInteger(seed))
let state = seed
function next(n: number) {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0
  return (state >>> 8) % n
}

function compare(png: Uint8Array, width: number) {
  const expected = png_scale(png, width)
  assert(expected)
  let calls = 0
  const required: Scale = (...args) => {
    calls++
    const reply = native(...args)
    assert(reply, 'native reply required')
    return reply
  }
  const actual = png_scale(png, width, required)
  assert(actual)
  assert.equal(calls, 1)
  assert.deepEqual(png_decode(actual), png_decode(expected))
  // Match IHDR including opacity and every color chunk, before compressed bytes.
  const profile = (p: Uint8Array) => {
    const b = Buffer.from(p)
    return b.subarray(0, b.indexOf('IDAT') - 4)
  }
  assert.deepEqual(profile(actual), profile(expected))
}

function generated() {
  const icc = Buffer.concat([Buffer.from('P3\0\0'), deflateSync('icc')])
  const chunks = [
    ['iCCP', icc], ['gAMA', Buffer.alloc(4)], ['sRGB', Buffer.alloc(1)],
    ['cHRM', Buffer.alloc(32)], ['cICP', Buffer.from([1, 13, 0, 1])],
  ] as const
  for (let i = 0; i < count; i++) {
    const width = 2 + next(121)
    const height = 1 + next(97)
    const colour = i % 2 === 0 ? 2 : 6
    const alpha = i % 6 === 1 ? 0 : i % 6 === 3 ? 255 : null
    const samples = () => {
      const rgb = [next(256), next(256), next(256)]
      return colour === 6 ? [...rgb, alpha ?? next(256)] : rgb
    }
    const png = png_write({ width, height, colour, depth: 8, samples, chunks: [chunks[i % 5]!] })
    compare(png, 1 + next(width - 1))
  }
}

function fallback() {
  const unexpected = () => assert.fail('unsupported format reached the helper')
  const samples = () => [41, 52, 69]
  const spec = { width: 23, height: 7, colour: 2 as const, samples, depth: 8 }
  for (const png of [
    png_write({ ...spec, interlaced: true }),
    png_write({ ...spec, depth: 16 }),
    png_write({ ...spec, colour: 0, samples: () => [42] }),
    png_write({ ...spec, colour: 4, samples: () => [42, 69] }),
    screen_quarters(23, 7, true),
  ]) {
    const expected = png_scale(png, 8)
    assert(expected)
    assert.deepEqual(png_scale(png, 8, unexpected), expected)
  }
}

function protocol() {
  const input = deflateSync(Buffer.alloc(7))
  const run = (data: Uint8Array, declared = data.length) => {
    const result = spawnSync(binary, ['2', '1', '3', '1', String(declared)], { input: data })
    assert.equal(result.signal, null)
    if (result.status === 0) return picture_reply(result.stdout)
    assert.equal(result.status, 1)
    assert.equal(result.stdout.byteLength, 0)
    return null
  }
  assert.deepEqual(inflateSync(run(input)!.data), Buffer.alloc(4))
  for (let end = 0; end < input.length; end++) {
    assert.equal(run(input.subarray(0, end)), null)
    assert.equal(run(input.subarray(0, end), input.length), null)
  }
  assert.equal(run(input, input.length - 1), null)
  assert.equal(run(input, picture_bytes_max + 1), null)
  assert.equal(run(deflateSync(Buffer.alloc(6))), null)
  assert.equal(run(deflateSync(Buffer.alloc(8))), null)
  assert.equal(run(deflateSync(Buffer.alloc(7, 5))), null)

  const scale = picture_native(binary)
  for (const height of [511, 512]) {
    const data = deflateSync(Buffer.alloc((512 * 3 + 1) * height))
    assert.equal(scale(512, height, 3, 64, data) !== null, height === 512)
  }
}

async function queue() {
  const copies = new PictureCopies(binary)
  const png = screen_quarters(801, 509)
  const widths = [64, 128, 256, 512]
  const expected = widths.map((w) => png_decode(png_scale(png, w)!))
  const jobs = Array.from({ length: 48 }, async () => {
    const index = next(widths.length)
    const key = 'a'.repeat(64)
    const actual = await copies.copy(key, widths[index]!, () => png)
    assert(actual instanceof Uint8Array)
    assert.deepEqual(png_decode(actual), expected[index]!)
  })
  await Promise.all(jobs)
}

console.log('Yink PNG SEED=' + seed + ' CASES=' + count)
protocol()
fallback()
generated()
await queue()
console.log('Protocol, fallback, generated pictures and queue passed')
