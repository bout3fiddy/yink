import { expect, test } from 'bun:test'
import type { DocumentRecord } from '../shared/document_hash'
import { page_hashes, page_shot_bytes_max, path_page_shots } from '../shared/page_shots'
import { png_blank } from '../shared/png'
import { preview_put } from './http_body'
import type { Board } from './board'
import { page_shots_route } from './http_page_shots'
import { PageShots } from './page_shots'

const page = 'page:a'
const paper = { id: page, typeName: 'page' }
const shape = { id: 'shape:a', typeName: 'shape', parentId: page, x: 1 }
const png = png_blank()

function drawing() {
  let clock = 0
  let reads = 0
  const shots = new PageShots({
    clock: () => clock,
    records: () => {
      reads += 1
      return [paper, { ...shape, x: clock }]
    },
  })
  const hash = shots.hashes().get(page)!
  const change = () => clock++
  return { shots, hash, change, reads: () => reads }
}

test('the hash follows groups, bindings and shared pictures, only on the pages using them', () => {
  const shape_b = { ...shape, id: 'shape:b', parentId: 'page:b' }
  const b = { id: 'page:b', typeName: 'page' }
  const child = { ...shape, id: 'shape:c', parentId: shape.id, props: { assetId: 'asset:c' } }
  const asset = { id: 'asset:c', typeName: 'asset', name: 'first' }
  const arrow = { id: 'binding:c', typeName: 'binding', fromId: child.id, toId: shape.id }
  const records = [paper, shape, child, b, shape_b]
  const hashes = page_hashes([...records, arrow, asset])
  expect(hashes.size).toBe(2)
  expect(page_hashes([asset, arrow, ...records])).toEqual(hashes)
  expect(page_hashes([...records, asset]).get(page)).not.toBe(hashes.get(page))
  const next = { ...asset, name: 'next' }
  const changed = page_hashes([...records, arrow, next])
  expect(changed.get(page)).not.toBe(hashes.get(page))
  expect(changed.get(b.id)).toBe(hashes.get(b.id))
  expect(page_hashes(records, new Set([page])).size).toBe(1)
  expect(page_hashes([shape, child, arrow, asset]).size).toBe(0)
})

test('the hash follows group nesting deeper than 64 and terminates on parent cycles', () => {
  let parent = page
  const records: DocumentRecord[] = [paper]

  for (let depth = 0; depth < 70; depth += 1) {
    const id = `shape:group-${depth}`
    records.push({ ...shape, id, parentId: parent } as DocumentRecord)
    parent = id
  }

  const leaf = (x: number) => ({ ...shape, id: 'shape:leaf', parentId: parent, x })
  const before = page_hashes([...records, leaf(1)])
  const after = page_hashes([...records, leaf(2)])
  expect(before.get(page)).toBeDefined()
  expect(after.get(page)).not.toBe(before.get(page))

  const cycle_a = { ...shape, id: 'shape:ca', parentId: 'shape:cb' } as DocumentRecord
  const cycle_b = { ...shape, id: 'shape:cb', parentId: 'shape:ca' } as DocumentRecord
  expect(page_hashes([paper, cycle_a, cycle_b]).size).toBe(0)
})

test('the board takes one snapshot per clock, even across a full list of reads', () => {
  const { shots, hash, reads } = drawing()
  expect(shots.put(page, hash, png)).toBe('kept')
  expect(shots.get(page, hash)).toEqual(png)
  expect(shots.fresh()).toEqual({ [page]: hash })
  expect(reads()).toBe(1)
})

test('a stale address stops working at the edit, before any replacement is drawn', () => {
  const { shots, hash, change } = drawing()
  expect(shots.put(page, hash, png)).toBe('kept')
  change()
  expect(shots.fresh()).toEqual({})
  expect(shots.get(page, hash)).toBeNull()
  expect(shots.put(page, hash, png)).toBe('stale')
})

test('a header or a damaged file cannot displace a picture', () => {
  const { shots, hash } = drawing()
  expect(shots.put(page, hash, png)).toBe('kept')
  const damaged = png.slice()
  damaged[42]! ^= 1
  for (const bad of [png.slice(0, 24), damaged, png.slice(0, -1), new Uint8Array()]) {
    expect(shots.put(page, hash, bad)).toBe('refused')
    expect(shots.get(page, hash)).toEqual(png)
  }
})

function route() {
  const { shots, hash, change } = drawing()
  const board = { page_shots: shots } as Board
  const url = new URL(path_page_shots, 'http://localhost')
  const address = '?page=' + page + '&hash=' + hash
  let owner = true
  const call = (path = address, data?: Uint8Array, length = data?.byteLength) => {
    const link = new URL(url.href + path)
    const request = new Request(link, {
      method: data ? 'PUT' : 'GET',
      body: data as Uint8Array<ArrayBuffer> | undefined,
      headers: length === undefined ? {} : { 'content-length': String(length) },
    })
    return page_shots_route(
      request,
      link,
      (run) => run(board),
      () => owner,
    )
  }
  return { call, address, change, hash, revoke: () => (owner = false) }
}

test('a picture is checked again after every edit or change of permission', async () => {
  const { call, address, change, hash } = route()
  expect((await call('')).status).toBe(200)
  expect((await call()).status).toBe(404)
  expect((await call('?page=bad')).status).toBe(400)
  expect((await call(address, png, page_shot_bytes_max + 1)).status).toBe(413)
  expect((await call(address, png, -1)).status).toBe(411)
  expect((await call(address, png, 1)).status).toBe(400)
  expect((await call(address, png.slice(0, 24))).status).toBe(415)
  expect((await call(address, png)).status).toBe(204)
  expect(await (await call('')).json()).toEqual({ pages: { [page]: hash } })
  const image = await call()
  expect(image.headers.get('content-type')).toBe('image/png')
  expect(image.headers.get('cache-control')).toContain('no-store')
  expect([...new Uint8Array(await image.arrayBuffer())]).toEqual([...png])
  change()
  expect((await call()).status).toBe(404)
  expect((await call(address, png)).status).toBe(409)
})

test('an image cannot remain in browser or service worker caches after revocation', async () => {
  const { call, address } = route()
  expect((await call(address, png)).status).toBe(204)
  expect((await call()).headers.get('cache-control')).toContain('no-store')
})

test('a device forgotten while its upload is arriving cannot publish it', async () => {
  const { call, address, revoke } = route()
  const writing = call(address, png)
  revoke()
  expect((await writing).status).toBe(403)
  expect(await (await call('')).json()).toEqual({ pages: {} })
})

test('pictures depending on screen-local visibility never enter the shared index', () => {
  for (const meta of [{ script: { source: 'hide()' } }, { sketch: { source: 'paint()' } }]) {
    const local = { ...shape, meta }
    expect(page_hashes([paper, local]).size).toBe(0)
  }
  const doc = { id: 'document:document', typeName: 'document', meta: { view_controls: [{}] } }
  expect(page_hashes([doc, paper, shape]).size).toBe(0)
})

test('slow drawing and page uploads share a bound and release it after any outcome', async () => {
  const budget = { available: 8 }
  const run = (length: number, body: BodyInit, owner = true) => {
    const request = new Request('http://localhost', {
      method: 'PUT',
      headers: { 'content-length': String(length) },
      body,
    })
    return preview_put(
      request,
      8,
      () => owner,
      () => new Response(null),
      budget,
    )
  }
  let release = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      release = () => {
        controller.enqueue(new Uint8Array(6))
        controller.close()
      }
    },
  })
  const held = run(6, stream, false)
  const refused = await run(3, 'abc')
  release()
  expect((await held).status).toBe(403)
  expect(refused.status).toBe(503)
  expect((await run(8, 'a')).status).toBe(400)
  expect((await run(8, 'abcdefgh')).status).toBe(200)
  expect(budget.available).toBe(8)
})
