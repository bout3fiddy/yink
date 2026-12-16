// Exercise git's real raw records, merge base and CLI outputs without a remote or a token.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main_jobs } from './gate_report'

test('a focused gate needs an ordinary edit, the current base and a passing main push', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-'))
  try {
    check_repository(cwd)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

function check_repository(cwd: string) {
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd, encoding: 'utf8' }).trim()
  const save = (path: string, text = 'initial') => writeFileSync(join(cwd, path), text)
  const commit = () => {
    git('add', '--all')
    git('commit', '-qm', 'change')
    return git('rev-parse', 'HEAD')
  }

  git('init', '-q', '-b', 'main')
  mkdirSync(join(cwd, 'tests'))
  save('README.md')
  save('tests/phone.e2e.ts')
  const base = commit()
  git('update-ref', 'refs/remotes/origin/main', base)
  git('checkout', '-qb', 'work')
  const run = {
    headSha: base, headBranch: 'main', event: 'push', status: 'completed', conclusion: 'success',
    jobs: main_jobs.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  }
  const gh = '#!/bin/sh\nif [ "$2" = list ]; then echo 123; else echo "$RUN"; fi\n'
  writeFileSync(join(cwd, 'gh'), gh, { mode: 0o700 })
  save('tests/phone.e2e.ts', 'edit')
  git('add', 'tests/phone.e2e.ts')
  const scope = (reply = JSON.stringify(run), full = 'false') => {
    const env = { PATH: cwd + ':' + process.env.PATH, GATE_FULL: full, RUN: reply }
    return execFileSync(process.execPath, [join(import.meta.dir, 'gate_scope.ts'), base], {
      cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  }
  expect(scope()).toStartWith('scope=full')
  git('commit', '-qm', 'journey')
  const focused = 'scope=focused\njourneys=["phone"]\n' +
    'reason=only independent journeys, site or unit inputs'
  expect(scope()).toBe(focused)
  expect(scope(JSON.stringify({ ...run, jobs: run.jobs.slice(1) }))).toStartWith('scope=full')
  expect(scope('[]')).toStartWith('scope=full')
  expect(scope('unavailable')).toStartWith('scope=full')
  expect(scope(undefined, 'true')).toStartWith('scope=full')
  // The actual job has none of the changed files on disk.
  git('sparse-checkout', 'set', '--no-cone', '/src/dev/')
  expect(existsSync(join(cwd, 'tests/phone.e2e.ts'))).toBe(false)
  expect(scope()).toBe(focused)
  git('sparse-checkout', 'disable')
  git('mv', 'tests/phone.e2e.ts', 'tests/renamed.e2e.ts')
  git('commit', '-qm', 'rename')
  expect(scope()).toStartWith('scope=full')
}
