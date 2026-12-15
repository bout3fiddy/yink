import { expect, test } from 'bun:test'
import { png_blank } from '../shared/png'
import { page_shot_bytes_max, page_shots_count_max } from '../shared/page_shots'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { shots_read, shots_save, type Shot } from './page_shot_file'
import { PageShots } from './page_shots'
import { envelope_encode, previews_bytes_max, StorageError } from './storage'

const square = { typeName: 'shape', id: 'shape:a', parentId: 'page:a' }
const page = { typeName: 'page', id: 'page:a' }
const regular = [page, square]

function board() {
  const file = { disk: new SimulatedDisk(), session: 'default' }
  const open = (records: { typeName: string; id: string; [key: string]: unknown }[] = regular) =>
    new PageShots({ clock: () => 1, records: () => records, file: () => file })
  const first = open()
  const hash = first.hashes().get(page.id)!
  const bytes = png_blank()
  expect(first.put(page.id, hash, bytes)).toBe('kept')
  first.save()
  return { file, open, hash, bytes }
}

const hidden = { ...square, meta: { script: true } }
const views = { typeName: 'document', id: 'document:x', meta: { view_controls: {} } }
for (const [reason, records] of [
  ['deleted', []],
  ['moved', [page, { ...square, x: 25 }]],
  ['scripted', [page, hidden]],
  ['private', [...regular, views]],
] as const) {
  test('a ' + reason + ' page loses its saved preview even with Pages closed', () => {
    const { file, open, hash } = board()
    expect(shots_read(file).size).toBe(1)
    open([...records]).save(true)
    expect(shots_read(file).size).toBe(0)
    expect(open([...records]).get(page.id, hash)).toBeNull()
  })
}

test('I/O failure loses only optional previews, including a bad temporary file', () => {
  for (const code of ['ERR_FS_EISDIR', 'ENOSPC', 'EIO', 'EACCES']) {
    const { file, open, hash, bytes } = board()
    const fail = () => { throw Object.assign(new Error(), { code }) }
    file.disk.read = fail
    file.disk.write_atomic = fail
    const shots = open()
    expect(shots.fresh()).toEqual({})
    expect(shots.put(page.id, hash, bytes)).toBe('kept')
    shots.save()
    expect(shots.get(page.id, hash)).toEqual(bytes)
  }
})

test('same drawing, different board, broken file or invalid entry yields no preview', () => {
  const { open, file, hash, bytes } = board()
  expect(shots_read({ ...file, session: '1'.repeat(16) }).size).toBe(0)
  const data = file.disk.read('pages.cache')!
  const item = Buffer.concat([Buffer.from(page.id + ' ' + hash + ' ' + bytes.length + '\n'), bytes])
  const header = Buffer.from('default\n')
  for (const bad of [
    Buffer.concat([item, item]), item.slice(0, -1), Buffer.from('X'.repeat(200)),
    Buffer.concat([item, Buffer.from('extra')]), Buffer.from('page:a ' + hash + ' 0001\nx'),
    Buffer.concat([item.slice(0, -4), Buffer.alloc(4)]),
  ]) {
    const payload = Buffer.concat([header, bad])
    const encoded = envelope_encode({ kind: 'previews', label: '1', payload })
    file.disk.write_atomic('pages.cache', encoded)
    expect(open().fresh()).toEqual({})
    expect(open().get(page.id, hash)).toBeNull()
  }
  for (const bad of [data.slice(0, -1), data.slice(1)]) {
    file.disk.write_atomic('pages.cache', bad)
    expect(open().fresh()).toEqual({})
  }
})

test('old disk pixels cannot replace newer uploads and reads are lazy', () => {
  const { open, file, bytes, hash } = board()
  let reads = 0
  const read = file.disk.read.bind(file.disk)
  file.disk.read = (name) => {
    reads++
    return read(name)
  }
  const next = open()
  next.save()
  expect(reads).toBe(0)
  expect(next.put(page.id, hash, bytes)).toBe('kept')
  expect(next.fresh()).toEqual({ [page.id]: hash })
  expect(next.get(page.id, hash)).toEqual(bytes)
  expect(reads).toBe(1)
})

test('full files end at a whole picture and a later smaller picture can still fit', () => {
  const { file, hash } = board()
  const held = new Map<string, Shot>()
  for (let i = 0; i < page_shots_count_max - 1; i++) {
    held.set('page:' + i, { hash, bytes: new Uint8Array(page_shot_bytes_max) })
  }
  held.set(page.id, { hash, bytes: png_blank() })
  shots_save(file, held)
  const restored = shots_read(file)
  expect(restored.size).toBe(Math.floor((previews_bytes_max - 1) / page_shot_bytes_max) + 1)
  expect(restored.get(page.id)?.bytes).toEqual(png_blank())
})

test('a damaged file is optional, a crash or a programming error still stops work', () => {
  const { file, open } = board()
  for (const error of [new StorageError(), new SimulatedCrash(), new TypeError()]) {
    file.disk.read = () => { throw error }
    if (error instanceof StorageError) expect(open().fresh()).toEqual({})
    else expect(() => open().fresh()).toThrow(error)
  }
})

test('an edit without any saved or requested preview never hashes the drawing on close', () => {
  const disk = new SimulatedDisk()
  let reads = 0
  const shots = new PageShots({
    clock: () => 1,
    records: () => {
      reads++
      return regular
    },
    file: () => ({ session: 'default', disk }),
  })
  shots.save(true)
  expect(reads).toBe(0)
  expect(disk.read('pages.cache')).toBeNull()
})
