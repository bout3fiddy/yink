// The number this source goes by in a run. People have the newest release; when this source is past
// it and still under its number, it is taken for the one to come.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../../shared/assert'

export const root = path.resolve(import.meta.dir, '../../..')

// What git says, or null where there is no history to ask.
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

// The releases that some tags name, newest first. One under a higher number than this source came
// after it. A copy of the repository without its history does not say that in another way.
export function released_of(tags: readonly string[]): string[] {
  const found = tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag)).map((tag) => tag.slice(1))
    .filter((one) => !older(packaged, one))
  return found.sort((one, other) => older(one, other) ? 1 : -1)
}

// The last of each minor release, of releases that stand newest first.
export const minors_of = (all: readonly string[]): string[] => all.filter((one, at) =>
  all.findIndex((other) => parts(other)[0] === parts(one)[0] &&
    parts(other)[1] === parts(one)[1]) === at)

const all = released_of((git('tag', '--list', 'v*') ?? '').split('\n'))
// Those people have.
export const released_minors: readonly string[] = minors_of(all)
// The newest one, or null when this copy of the repository does not say.
export const released: string | null = all[0] ?? null
export const version = released === packaged ? version_after(packaged) : packaged
