// Run each worker in a fresh process. Misses include worker dispatch, all IPC and encoding.
// Distinct hashes force cache misses for identical bytes. Fixture setup happens in the parent.
import { strict as assert } from 'node:assert'
import { PictureCopies } from '../../src/server/picture_copies'
import { native_pixels_min, picture_native } from '../../src/server/picture_native'
import { png_decode, png_encode, png_scale } from '../../src/server/png_scale'
import { screen_noise, screen_quarters } from '../../tests/picture_file'

const binary = import.meta.dir + '/target/release/yink-png'
const rounds = Number(process.env.ROUNDS ?? 7)
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 101)

function filtered(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const ink = y % 37 < 13 && x % 19 > 10
      rgba[i] = ink ? 6 : (x >> 5) + 145
      rgba[i + 1] = ink ? 23 : (y >> 4) + 85
      rgba[i + 2] = ink ? 40 : 217
      rgba[i + 3] = y % 501 < 32 ? 57 : 255
    }
  }
  return png_encode({ width, height, rgba })
}

async function probe(mode: string, width: number) {
  const png = await Bun.stdin.bytes()
  const copies = new PictureCopies(mode === 'rust' ? binary : undefined)
  const ms = []
  let last: Uint8Array | undefined
  for (let i = 0; i <= rounds; i++) {
    const key = i.toString(16).padStart(64, '0')
    const start = performance.now()
    const result = await copies.copy(key, width, () => png)
    ms.push(performance.now() - start)
    assert(result instanceof Uint8Array)
    last = result
  }
  assert(last)
  const cold = ms.shift()
  ms.sort((a, b) => a - b)
  const warm = ms[Math.floor(ms.length / 2)]
  const hash = Bun.hash(png_decode(last)!.rgba).toString(16)
  const encoded = Bun.hash(last).toString(16)
  console.log(JSON.stringify({ cold, warm, bytes: last.length, hash, encoded, ms }))
}

function compare(name: string, png: Uint8Array, width: number) {
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const area = header.getUint32(16) * header.getUint32(20)
  let hash
  for (const mode of (process.argv[2] ?? 'ts,rust').split(',')) {
    assert(mode === 'rust' || mode === 'ts')
    const child = Bun.spawnSync([process.execPath, import.meta.path, mode, String(width)], {
      stdin: png,
      stderr: 'inherit',
    })
    assert(child.success)
    const result = JSON.parse(child.stdout.toString())
    // Outside the timed process, require an actual Rust response for large pictures.
    if (mode === 'rust' && area >= native_pixels_min) {
      const scale = picture_native(binary)
      let called = false
      const expected = png_scale(png, width, (...args) => {
        called = true
        const reply = scale(...args)
        assert(reply, 'native reply required')
        return reply
      })
      assert(called && expected)
      assert.equal(result.encoded, Bun.hash(expected).toString(16))
    }
    if (hash) assert.equal(result.hash, hash)
    hash = result.hash
    const cpu = Number(child.resourceUsage.cpuTime.total) / 1000
    console.log(JSON.stringify({ name, mode, rounds, width, input: png.length, cpu, ...result }))
  }
}

if (process.argv[3]) await probe(process.argv[2]!, Number(process.argv[3]))
else {
  compare('small', screen_quarters(256, 200), 128)
  compare('medium', screen_quarters(768, 512), 256)
  compare('iPad', screen_quarters(2732, 2048), 512)
  compare('alpha', filtered(1920, 1080), 1024)
  compare('noise', screen_noise(1280, 720), 512)
}
