// Recordings of one message joined into one, without encoding them again. A recorder's file
// cannot be opened to add to it, and two laid end to end are not one: Safari's decoder lost
// seconds of them (2026-12-16). So the first's header is kept, and every block of each is
// written into new clusters whose times follow on. Only what a browser's recorder writes is
// read: WebM with one track of Opus.

const id = {
  ebml: 0x1a45dfa3,
  segment: 0x18538067,
  info: 0x1549a966,
  scale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  cluster: 0x1f43b675,
  time: 0xe7,
  block: 0xa3,
  group: 0xa0,
  grouped: 0xa1,
} as const

const cluster_ms_max = 5000
const block_ms_usual = 20

type Element = { id: number; at: number; body: number; end: number }
type Block = { ms: number; track: Uint8Array; flags: number; data: Uint8Array }
type Recorded = {
  header: Uint8Array
  info: Uint8Array
  tracks: Uint8Array
  scale: number
  blocks: Block[]
}

// A variable length number: an id keeps its marker, a size does not. A size of all ones is
// unknown, as a recorder writes what it has not finished.
function number_read(bytes: Uint8Array, at: number, marked: boolean) {
  const first = bytes[at]

  if (first === undefined) return null

  let length = 1

  while (length <= 8 && !(first & (0x100 >> length))) length++

  if (length > 8 || at + length > bytes.length) return null

  const mask = (0x100 >> length) - 1
  let value = marked ? first : first & mask
  let ones = !marked && value === mask

  for (let index = 1; index < length; index++) {
    value = value * 256 + bytes[at + index]!
    ones &&= bytes[at + index] === 0xff
  }

  return { value: ones ? -1 : value, length }
}

// The element at `at`, its end -1 where its size is unknown.
function element_read(bytes: Uint8Array, at: number): Element | null {
  const name = number_read(bytes, at, true)
  const size = name && number_read(bytes, at + name.length, false)

  if (!name || !size) return null

  const body = at + name.length + size.length
  return { id: name.value, at, body, end: size.value < 0 ? -1 : body + size.value }
}

const unsigned = (bytes: Uint8Array) => bytes.reduce((total, byte) => total * 256 + byte, 0)

function children(bytes: Uint8Array): { one: Element; all: Uint8Array; body: Uint8Array }[] {
  const found = []

  for (let at = 0; at < bytes.length; ) {
    const one = element_read(bytes, at)

    if (!one || one.end < 0 || one.end > bytes.length) break

    found.push({ one, all: bytes.subarray(at, one.end), body: bytes.subarray(one.body, one.end) })
    at = one.end
  }

  return found
}

function block_read(body: Uint8Array, cluster_ms: number): Block | null {
  const track = number_read(body, 0, false)

  if (!track || body.length <= track.length + 3) return null

  const relative = ((body[track.length]! << 24) >> 16) | body[track.length + 1]!
  return {
    ms: cluster_ms + relative,
    track: body.subarray(0, track.length),
    flags: body[track.length + 2]!,
    data: body.subarray(track.length + 3),
  }
}

// The segment and its clusters are walked into, so their sizes may be unknown. What was cut
// off at the end is left out.
function recording_read(bytes: Uint8Array): Recorded | null {
  const head = element_read(bytes, 0)

  if (head?.id !== id.ebml || head.end < 0) return null

  const segment = element_read(bytes, head.end)

  if (segment?.id !== id.segment) return null

  const found: Partial<Recorded> = { header: bytes.subarray(0, head.end), scale: 1_000_000 }
  const blocks: Block[] = []
  let cluster_ms = 0

  for (let at = segment.body; at < bytes.length; ) {
    const one = element_read(bytes, at)

    if (!one) break

    if (one.id === id.cluster) {
      at = one.body
      continue
    }

    if (one.end < 0 || one.end > bytes.length) break

    const body = bytes.subarray(one.body, one.end)

    if (one.id === id.tracks) found.tracks = bytes.subarray(at, one.end)

    if (one.id === id.info) Object.assign(found, info_read(body))

    if (one.id === id.time) cluster_ms = unsigned(body)

    const inner = one.id === id.group ? children(body).find((c) => c.one.id === id.grouped) : null
    const data = one.id === id.block ? body : inner?.body
    const block = data && block_read(data, cluster_ms)

    if (block) blocks.push(block)

    at = one.end
  }

  const { header, info, tracks, scale } = found

  if (!header || !info || !tracks || !scale || blocks.length === 0) return null

  return { header, info, tracks, scale, blocks }
}

// The segment's facts without its length, which would cut a longer recording short.
function info_read(body: Uint8Array) {
  const kept = children(body).filter((child) => child.one.id !== id.duration)
  const scale = kept.find((child) => child.one.id === id.scale)
  const info = element(id.info, joined(kept.map((child) => child.all)))
  return { info, scale: scale ? unsigned(scale.body) : 1_000_000 }
}

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0

  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }

  return whole
}

const bytes_of = (value: number, length: number) =>
  Uint8Array.from({ length }, (_, at) => Math.floor(value / 256 ** (length - 1 - at)) % 256)

// An element with its size in four bytes, room for more than a recording may be.
function element(name: number, body: Uint8Array) {
  const length = name > 0xffffff ? 4 : name > 0xffff ? 3 : name > 0xff ? 2 : 1
  return joined([bytes_of(name, length), bytes_of(0x10000000 + body.length, 4), body])
}

function clusters_write(blocks: readonly Block[]) {
  const clusters: Uint8Array[] = []

  for (let next = 0; next < blocks.length; ) {
    const start = blocks[next]!.ms
    const body = [element(id.time, bytes_of(start, 4))]

    for (; next < blocks.length && blocks[next]!.ms - start < cluster_ms_max; next++) {
      const { ms, track, flags, data } = blocks[next]!
      // A block from a group has no keyframe mark; every Opus block is one.
      const marks = Uint8Array.of(flags | 0x80)
      body.push(element(id.block, joined([track, bytes_of(ms - start, 2), marks, data])))
    }

    clusters.push(element(id.cluster, joined(body)))
  }

  return clusters
}

// The recordings as one, each after the last; null when one of them cannot be read.
export function webm_join(files: readonly Uint8Array[]): Uint8Array<ArrayBuffer> | null {
  const read = files.map(recording_read)
  const first = read[0]

  if (!first || read.some((one) => one === null || one.scale !== first.scale)) return null

  const blocks: Block[] = []
  let offset = 0

  for (const one of read as Recorded[]) {
    const origin = one.blocks[0]!.ms
    const last = one.blocks.at(-1)!.ms
    const step = last - (one.blocks.at(-2)?.ms ?? last - block_ms_usual)

    for (const block of one.blocks) blocks.push({ ...block, ms: block.ms - origin + offset })

    offset = blocks.at(-1)!.ms + Math.max(1, step)
  }

  // A segment of unknown size, as the recorder itself writes it.
  const unknown = Uint8Array.of(1, 255, 255, 255, 255, 255, 255, 255)
  const segment = joined([bytes_of(id.segment, 4), unknown])
  const clusters = clusters_write(blocks)
  return joined([first.header, segment, first.info, first.tracks, ...clusters])
}
