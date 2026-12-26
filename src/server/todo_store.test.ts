import { expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { StorageError } from './storage'
import { TodoStore } from './todo_store'

const board = 'default'
const item = { id: '00000000-0000-0000-0000-000000000001', title: 'first', board }

test('a damaged todo file is refused and kept instead of being emptied and replaced', () => {
  const disk = new SimulatedDisk()
  const store = new TodoStore(disk)
  expect(store.suggest({ ...item, who: 'Sage', key: 'lesson' }, 10).ok).toBe(true)
  const saved = disk.read('todos.state')
  expect(saved).not.toBeNull()

  for (const damaged of [
    saved!.slice().map((byte, at) => (at === saved!.length - 1 ? byte ^ 1 : byte)),
    new Uint8Array(),
    saved!.slice(0, saved!.length - 8),
  ]) {
    disk.write_atomic('todos.state', damaged)
    const next = new TodoStore(disk)
    expect(() => next.read(10)).toThrow(StorageError)
    expect(() => next.add(item, 20)).toThrow(StorageError)
    expect(disk.read('todos.state')).toEqual(damaged)
  }
})
