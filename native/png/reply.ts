import { strict as assert } from 'node:assert'
import { crc32 } from 'node:zlib'
import { picture_reply } from '../../src/server/picture_native'
import { picture_bytes_max } from '../../src/shared/board_picture'

function reply(bytes: number) {
  const b = Buffer.alloc(13 + bytes)
  b.write('YPG1')
  b[4] = 4
  b.writeUInt32BE(bytes, 5)
  b.writeUInt32BE(crc32(b.subarray(13), crc32(b.subarray(4, 5))), 9)
  return b
}

const correct = reply(3)
assert.equal(picture_reply(correct)?.channels, 4)
assert.equal(picture_reply(reply(0)), null)
assert.equal(picture_reply(reply(picture_bytes_max))?.data.length, picture_bytes_max)
assert.equal(picture_reply(reply(picture_bytes_max + 1)), null)
for (let i = 0; i < correct.length; i++) {
  assert.equal(picture_reply(correct.subarray(0, i)), null)
  for (let bit = 0; bit < 8; bit++) {
    const corrupt = Buffer.from(correct)
    corrupt[i] = corrupt[i]! ^ (1 << bit)
    assert.equal(picture_reply(corrupt), null, 'corruption at ' + i + '/' + bit)
  }
}
