import { afterEach, expect, test } from 'bun:test'
import {
  feed_cache_prefix,
  key_family,
  mark_get,
  mark_set,
  marks_held_forget,
  storage_most,
} from './device_marks'

// A browser's storage with room for so many characters, as a full one refuses.
class Room {
  readonly kept = new Map<string, string>()
  constructor(readonly chars_max: number) {}
  get length() {
    return this.kept.size
  }
  key(at: number) {
    return [...this.kept.keys()][at] ?? null
  }
  getItem(key: string) {
    return this.kept.get(key) ?? null
  }
  removeItem(key: string) {
    this.kept.delete(key)
  }
  setItem(key: string, value: string) {
    const others = [...this.kept].filter(([name]) => name !== key)
    const chars = others.reduce((sum, [name, text]) => sum + name.length + text.length, 0)
    if (chars + key.length + value.length > this.chars_max) throw Error('QuotaExceededError')
    this.kept.set(key, value)
  }
}

afterEach(marks_held_forget)

test('a mark a full device refuses still reads back while the page is open', () => {
  const room = new Room(20)
  room.setItem('read', '1')
  mark_set('read', '2'.repeat(40), () => room)
  expect(room.getItem('read')).toBe('1')
  expect(mark_get('read', () => room)).toBe('2'.repeat(40))
  mark_set('read', '3', () => room)
  expect(room.getItem('read')).toBe('3')
  expect(mark_get('read', () => room)).toBe('3')
})

test('saved dashboard answers make way for a mark, and a draft never does', () => {
  const room = new Room(100)
  const draft = 'tldraw-sync.chat.draft'
  room.setItem(draft, 'd'.repeat(30))
  room.setItem(`${feed_cache_prefix}a`, 'f'.repeat(20))
  mark_set('width', '6'.repeat(20), () => room)
  expect(room.getItem('width')).toBe('6'.repeat(20))
  expect(room.getItem(draft)).toBe('d'.repeat(30))
  expect(room.getItem(`${feed_cache_prefix}a`)).toBeNull()
})

test('storage that cannot be reached holds marks in the page', () => {
  const none = () => {
    throw Error('SecurityError')
  }
  expect(mark_get('width', none)).toBeNull()
  mark_set('width', '500', none)
  expect(mark_get('width', none)).toBe('500')
})

test('what fills the room is told by the app’s own names, never a board or an agent', () => {
  expect(key_family('tldraw-sync.chat.read.lanes.6a4e7f0b7700000e')).toBe(
    'tldraw-sync.chat.read.lanes',
  )
  expect(key_family('tldraw-sync.chat.6a4e7f0b7700000e.Wren')).toBe('tldraw-sync.chat')
  const room = new Room(200)
  room.setItem('yink.data-feed.v1.6a4e7f0b7700000e', 'f'.repeat(50))
  room.setItem('yink.data-feed.v1.339ae6b8b1000024', 'f'.repeat(50))
  room.setItem('width', '500')
  expect(storage_most(() => room)).toEqual({ family: 'yink.data-feed.v1', chars: 168 })
})
