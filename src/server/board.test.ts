import { afterEach, expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import { png_make, red } from '../../tests/picture_file'
import { picture_asset_id } from '../shared/board_picture'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { socket_minimal } from './http'

const schema = createTLSchema().serialize()
const registries: BoardRegistry[] = []
afterEach(() => { for (const registry of registries.splice(0)) registry.destroy() })
const picture = (shade: number) =>
  png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])
function image_shape(id: string, asset_id: string, parent: string) {
  return {
    id, typeName: 'shape', type: 'image', parentId: parent, index: 'a1',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { assetId: asset_id, w: 3, h: 2, playing: true, url: '', crop: null,
      flipX: false, flipY: false, altText: '' },
  }
}
function peer_open(board: Board, sid: string) {
  const raw = { readyState: WebSocket.OPEN as number, send: (_message: string) => {},
    close() { this.readyState = WebSocket.CLOSED } }
  const page = socket_minimal(raw)
  expect(board.session_open(sid, 'draw', page)).toBe(true)
  board.session_message(sid, page, JSON.stringify({
    type: 'connect', connectRequestId: sid, lastServerClock: 0, protocolVersion: 8, schema,
  }))
  let clock = 0
  return (diff: Record<string, unknown>) => {
    clock += 1
    board.session_message(sid, page, JSON.stringify({ type: 'push', clientClock: clock, diff }))
  }
}
test('a picture put or erased before a restart stays until its day passes', () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('Pictures across a restart')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const board = () => {
    const found = registry.board(session)
    if (found.kind !== 'board') throw new Error(found.kind)
    return found.board
  }
  const restart = () => {
    registry.close()
    registry = BoardRegistry.open(env)
    registries.push(registry)
  }
  const fresh = board().picture_put(picture(1), null)
  const erased = board().picture_put(picture(2), null)
  const stale = board().picture_put(picture(3), null)
  if (typeof fresh === 'string' || typeof erased === 'string' || typeof stale === 'string')
    throw new Error('not kept')
  const page = board().native.scene_read().records.find((r) => r.typeName === 'page')!.id
  const push = peer_open(board(), 'pad')
  push({ 'shape:img-erased': ['put', image_shape(
    'shape:img-erased', picture_asset_id(erased.hash), page)] })
  push({ 'shape:img-erased': ['remove'] })
  restart()
  expect(board().picture_kept(fresh.hash)).toBe(true)
  expect(board().picture_kept(erased.hash)).toBe(true)
  const after = peer_open(board(), 'pad-2')
  after({ 'shape:img-undo': ['put', image_shape(
    'shape:img-undo', picture_asset_id(erased.hash), page)] })
  expect(board().shapes().map((s) => s.id)).toEqual(['shape:img-undo'])
  time.advance(24 * 60 * 60 * 1000 + 1)
  restart()
  expect(board().picture_kept(fresh.hash)).toBe(false)
  expect(board().picture_read(stale.hash)).toBeNull()
  expect(board().picture_kept(erased.hash)).toBe(true)
})
