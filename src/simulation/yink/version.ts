import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../../shared/assert'

export const root = path.resolve(import.meta.dir, '../../..')

export function git(...words: string[]): string | null {
  try {
    return execFileSync('git', words, {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

const parts = (version: string) => version.split('.').map(Number) as [number, number, number]

export function older(version: string, than: string): boolean {
  const [a, b] = [parts(version), parts(than)]
  assert([...a, ...b].every(Number.isInteger), 'a release has three numbers')
  const at = a.findIndex((one, index) => one !== b[index])
  return at >= 0 && a[at]! < b[at]!
}

export function version_after(version: string): string {
  const [major, minor, patch] = parts(version)
  return `${major}.${minor}.${patch + 1}`
}

const packaged = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as
  { version: string }).version

export function released_of(tags: readonly string[]): string[] {
  const found = tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag)).map((tag) => tag.slice(1))
    .filter((one) => !older(packaged, one))
  return found.sort((one, other) => older(one, other) ? 1 : -1)
}

export const minors_of = (all: readonly string[]): string[] => all.filter((one, at) =>
  all.findIndex((other) => parts(other)[0] === parts(one)[0] &&
    parts(other)[1] === parts(one)[1]) === at)

const all = released_of((git('tag', '--list', 'v*') ?? '').split('\n'))
export const released_minors: readonly string[] = minors_of(all)
export const released: string | null = all[0] ?? null
export const version = released === packaged ? version_after(packaged) : packaged
