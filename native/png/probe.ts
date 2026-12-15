// Bundle next to the release worker, with no sources in that folder.
import { strict as assert } from 'node:assert'
import { PictureCopies } from '../../src/server/picture_copies'
import { png_decode, png_scale } from '../../src/server/png_scale'
import { screen_quarters } from '../../tests/picture_file'

const png = screen_quarters(800, 600)
const expected = png_decode(png_scale(png, 256)!)
const copies = new PictureCopies(process.argv[2])
const key = 'a'.repeat(64)
const read = () => png
const one = copies.copy(key, 256, read)
const two = copies.copy(key, 256, () => assert.fail('duplicate read'))
const scaled = await one
assert(scaled instanceof Uint8Array)
assert.equal(await two, scaled)
assert.equal(await copies.copy(key, 256, () => assert.fail('cache miss')), scaled)
assert.deepEqual(png_decode(scaled), expected)
console.log(process.version, 'picture copy OK')
