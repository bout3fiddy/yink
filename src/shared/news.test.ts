import { expect, test } from 'bun:test'
import {
  news_encode,
  news_same,
  news_unchanged,
  news_version_read,
  news_version_valid,
} from './news'

const version = '0123456789abcdef'

test('a list is sent whole under its version, which is read without parsing it', () => {
  const body = { sessions: [{ id: 'a', version: 'ffffffffffffffff' }], count_max: 64 }
  const sent = news_encode(version, JSON.stringify(body))
  expect(JSON.parse(sent)).toEqual({ version, ...body })
  expect(news_version_read(sent)).toBe(version)
})

test('only the answer that names the version asked about says nothing changed', () => {
  const said = news_unchanged(version)
  expect(news_version_read(said)).toBe(version)
  expect(news_same(said, version)).toBe(true)
  expect(news_same(said, 'f'.repeat(16))).toBe(false)
  expect(news_same(said, null)).toBe(false)
  expect(news_same(news_encode(version, '{"sessions":[]}'), version)).toBe(false)
})

// What a computer from before versions sends, and what no computer does.
for (const text of [
  '', 'null', '[]', '{}', '{"sessions":[]}', '{"sessions":[],"version":"0123456789abcdef"}',
  '{"version":7,"workflows":[]}', '{"version":"0123456789ABCDEF","a":1}', ' {"version":"0"}',
]) {
  test(`no version is read from ${text || 'nothing'}`, () => {
    expect(news_version_read(text)).toBeNull()
  })
}

test('a version is sixteen hex digits and nothing more', () => {
  expect(news_version_valid(version)).toBe(true)
  const others = ['', version + '0', version.slice(1), `${version}\n`, 'g'.repeat(16), 7, null]
  expect(others.filter(news_version_valid)).toEqual([])
})
