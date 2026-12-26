// Fetches the earlier releases the runs meet, for a copy of the repository that has no history.
//
//   bun src/simulation/yink/releases_fetch.ts

import { execFileSync } from 'node:child_process'
import { assert } from '../../shared/assert'
import { releases_wanted } from './releases'
import { minors_of, released_of, root } from './version'

const listed = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin', 'v*'], {
  cwd: root, encoding: 'utf8',
})
const tags = listed.split('\n').map((line) => line.split('\trefs/tags/')[1] ?? '')
const wanted = releases_wanted(minors_of(released_of(tags)))
assert(wanted.length > 1, 'the repository has releases')
const names = wanted.map((one) => `refs/tags/v${one}:refs/tags/v${one}`)
execFileSync('git', ['fetch', '--quiet', '--no-tags', '--depth', '1', 'origin', ...names], {
  cwd: root, stdio: 'inherit',
})
console.log(`Fetched ${wanted.join(', ')}.`)
