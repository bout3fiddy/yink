import { assert } from './assert'
import { frame, streams_max } from './relay_frames'

export type Lane = 'board' | 'live'
export const lane_label: Record<Lane, string> = { board: 'board', live: 'live' }

const ends = (type: number) => type === frame.ws_close || type === frame.abort

export class Lanes {
  private readonly live = new Set<number>()

  get live_streams(): number {
    assert(this.live.size <= 2 * streams_max, 'the streams kept are bounded')
    return this.live.size
  }

  sent(bytes: Uint8Array, opens_live: boolean): Lane {
    assert(typeof opens_live === 'boolean', 'a second channel is there or is not')
    const { type, id } = head(bytes)
    if (type === frame.ws_open && opens_live) this.add(id)
    const lane: Lane = this.live.has(id) ? 'live' : 'board'
    if (ends(type)) this.live.delete(id)
    assert(!ends(type) || !this.live.has(id), 'a stream ended is kept no longer')
    return lane
  }

  heard(bytes: Uint8Array, lane: Lane): void {
    assert(lane === 'board' || lane === 'live', 'a frame came by one of the two channels')
    const { type, id } = head(bytes)
    if (type === frame.ws_open && lane === 'live') this.add(id)
    if (ends(type)) this.live.delete(id)
    assert(!ends(type) || !this.live.has(id), 'a stream ended is kept no longer')
  }

  private add(id: number): void {
    assert(Number.isInteger(id) && id >= 0, 'a stream has a whole id')
    if (this.live.size < 2 * streams_max) this.live.add(id)
    assert(this.live.size <= 2 * streams_max, 'the streams kept are bounded')
  }
}

function head(bytes: Uint8Array): { type: number; id: number } {
  assert(bytes instanceof Uint8Array, 'a frame is bytes')
  if (bytes.length < 5) return { type: 0, id: 0 }
  const id = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1)
  assert(id >= 0 && id <= 0xffff_ffff, 'a stream id fits')
  return { type: bytes[0]!, id }
}
