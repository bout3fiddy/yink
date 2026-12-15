// Bundle next to the release worker, with no sources in that folder.
import { strict as assert } from 'node:assert'
import { native_program } from '../../src/cli/board_process'
import { rtc_compatible } from '../../src/server/rtc'
import { PictureCopies } from '../../src/server/picture_copies'
import { picture_native } from '../../src/server/picture_native'
import { png_decode, png_scale } from '../../src/server/png_scale'
import { screen_quarters } from '../../tests/picture_file'

const binary = native_program('png')
const peer = native_program('rtc')
assert(binary && peer && rtc_compatible(peer), 'missing or incompatible helper')
const png = screen_quarters(768, 512)
const expected = png_scale(png, 256)!
const native = picture_native(binary)
const actual = png_scale(png, 256, (...args) => {
  const reply = native(...args)
  assert(reply, 'native reply required')
  return reply
})
assert(actual)
assert.notDeepEqual(actual, expected, 'the fixture must distinguish the two encoders')
assert.deepEqual(png_decode(actual), png_decode(expected))
for (const program of [undefined, binary, binary + '-missing']) {
  const copies = new PictureCopies(program)
  const key = 'a'.repeat(64)
  const one = copies.copy(key, 256, () => png)
  const two = copies.copy(key, 256, () => assert.fail('duplicate read'))
  const scaled = await one
  assert(scaled instanceof Uint8Array)
  assert.equal(await two, scaled)
  assert.equal(await copies.copy(key, 256, () => assert.fail('cache miss')), scaled)
  // Node's structured clone turns a Buffer into Uint8Array. Compare bytes on both runtimes.
  assert(Buffer.from(scaled).equals(program === binary ? actual : expected))
}
console.log(process.version, 'native picture, fallback and peer version OK')
