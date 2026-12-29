import { assert } from './assert'

const version_pattern = /^[0-9a-f]{16}$/
const head_pattern = /^\{"version":"([0-9a-f]{16})"[,}]/

export const news_version_valid = (value: unknown): value is string =>
  typeof value === 'string' && version_pattern.test(value)

export function news_encode(version: string, body: string): string {
  assert(news_version_valid(version), 'a list is sent under its version')
  assert(body.startsWith('{"') && !body.startsWith('{"version"'), 'a list is an object of its own')
  const text = `{"version":"${version}",${body.slice(1)}`
  assert(text.endsWith('}'), 'a list is sent whole')
  assert(news_version_read(text) === version, 'a page reads the version a list is sent under')
  return text
}

export function news_unchanged(version: string): string {
  assert(news_version_valid(version), 'what has not changed is named')
  const text = JSON.stringify({ version, unchanged: true })
  assert(news_version_read(text) === version, 'a page reads the version it is told')
  return text
}

export function news_version_read(text: string): string | null {
  assert(typeof text === 'string', 'an answer is text')
  const version = head_pattern.exec(text)?.[1] ?? null
  assert(version === null || news_version_valid(version), 'a version read is one')
  return version
}

export const news_same = (text: string, version: string | null): boolean =>
  version !== null && text === news_unchanged(version)
