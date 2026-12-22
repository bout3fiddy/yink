// Exercise git's real raw records, merge base and CLI outputs without a remote or a token.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main_jobs } from './gate_report'
import { quick_files, unit_groups } from './gate_unit'

test('local quick checks reject a focused test that would hide a failing sibling', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'quick-'))
  try {
    const body = "import { test } from 'bun:test'\ntest('works', () => {})\n"
    for (const path of quick_files) {
      mkdirSync(join(cwd, path, '..'), { recursive: true })
      writeFileSync(join(cwd, path), body)
    }
    const run = () => Bun.spawnSync([process.execPath, join(import.meta.dir, 'gate_unit.ts'),
      'quick'], { cwd, env: { PATH: process.env.PATH } })
    expect(run().success).toBe(true)
    const focused = "test.only('alone', () => {})\ntest('missed', () => { throw Error() })"
    writeFileSync(join(cwd, quick_files[0]), body + focused)
    const result = run()
    expect(result.success).toBe(false)
    expect(result.stderr.toString()).toContain('.only is disabled')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('match Bun discovery even for a test written with mixed case', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'discovery-'))
  try {
    const names = ['a.test.tsx', 'b.spEc.ts', 'c_Spec.mjs', 'd.Test.ts', 'e_test.cjs', 'f.ts']
    for (const path of names) {
      const source = "import { test } from 'bun:test'\ntest('found', () => console.log('found " +
        path + "'))"
      writeFileSync(join(cwd, path), source)
    }
    const output = execFileSync(process.execPath, ['test'], {
      cwd, env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe',
    })
    const found = output.split('\n').filter((s) => s.startsWith('found ')).map((s) => s.slice(6))
    expect(found).toHaveLength(names.length - 1)
    expect(unit_groups(names).flat().sort()).toEqual(found.map((name) => './' + name).sort())
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

// Each scenario starts from its own working tree. In the combined test 97
// Git calls on a loaded runner consumed the deadline before the last check.
type Git = (...args: string[]) => string

function repository(check: (cwd: string, git: Git, commit: () => void) => void) {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-'))
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd, encoding: 'utf8' }).trim()
  const commit = () => {
    git('add', '--all')
    git('commit', '-qm', 'change')
  }
  try {
    git('init', '-q', '-b', 'main')
    mkdirSync(join(cwd, 'tests'))
    writeFileSync(join(cwd, 'README.md'), 'initial')
    writeFileSync(join(cwd, 'tests/phone.e2e.ts'), 'initial')
    commit()
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('checkout', '-qb', 'work')
    check(cwd, git, commit)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test('a focused gate needs an ordinary edit, the current base and a passing main push', () => {
  repository(check_scope)
})

test('main scope reuses a passing branch Linux run for exact commit and base', () => {
  repository((cwd, git) => {
    const base = git('rev-parse', 'HEAD')
    writeFileSync(join(cwd, 'README.md'), 'updated')
    git('add', 'README.md')
    git('commit', '-qm', 'docs')
    const head = git('rev-parse', 'HEAD')
    const step = (name: string) => ({ name, status: 'completed', conclusion: 'success' })
    const branch_run = {
      databaseId: 555, url: 'https://x/555', headSha: head, headBranch: 'work', event: 'push',
      status: 'completed', conclusion: 'success',
      jobs: [
        {
          databaseId: 1, name: 'scope', status: 'completed', conclusion: 'success',
          steps: [step('Linux base ' + base), step('Linux plan unit []')],
        },
        { databaseId: 2, name: 'unit, ubuntu-24.04', status: 'completed', conclusion: 'success' },
      ],
    }
    const main_run = {
      databaseId: 444, url: 'https://x/444', headSha: base, headBranch: 'main', event: 'push',
      status: 'completed', conclusion: 'success',
      jobs: main_jobs.map((name) => ({
        databaseId: 1, name, status: 'completed', conclusion: 'success',
      })),
    }
    const gh = [
      '#!/bin/sh',
      'if [ "$2" = list ]; then',
      '  case "$*" in',
      '    *"--branch main"*) echo 444 ;;',
      '    *) printf "%s\\n" "$LIST" ;;',
      '  esac',
      'elif [ "$3" = 555 ]; then',
      '  printf "%s\\n" "$BRANCH_RUN"',
      'else',
      '  printf "%s\\n" "$MAIN_RUN"',
      'fi',
      '',
    ].join('\n')
    writeFileSync(join(cwd, 'gh'), gh, { mode: 0o700 })
    const list = JSON.stringify([
      { databaseId: 555, headBranch: 'work', status: 'completed', conclusion: 'success' },
    ])
    const run_scope = (before: string, full = 'false', branch_json = JSON.stringify(branch_run)) =>
      execFileSync(
        process.execPath,
        [join(import.meta.dir, 'gate_scope.ts'), '--main', head, before],
        {
          cwd,
          env: {
            PATH: cwd + ':' + process.env.PATH, GATE_FULL: full,
            LIST: list, BRANCH_RUN: branch_json, MAIN_RUN: JSON.stringify(main_run),
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ).trim()
    expect(run_scope(base)).toBe(
      'scope=mac-only\njourneys=[]\nbranch_run=555\nreason=Linux jobs passed in branch run 555',
    )
    expect(run_scope(base, 'true')).toStartWith('scope=full\n')
    expect(run_scope('9'.repeat(40))).toStartWith('scope=full\n')
  })
})

function check_scope(cwd: string, git: Git) {
  const base = git('rev-parse', 'HEAD')
  const run = {
    headSha: base, headBranch: 'main', event: 'push', status: 'completed', conclusion: 'success',
    jobs: main_jobs.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  }
  const gh = '#!/bin/sh\nif [ "$2" = list ]; then echo 123; else echo "$RUN"; fi\n'
  writeFileSync(join(cwd, 'gh'), gh, { mode: 0o700 })
  writeFileSync(join(cwd, 'tests/phone.e2e.ts'), 'edit')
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

test('the current edit stays selected before staging, after staging and after commit', () => {
  repository(check_current_edit)
})

function check_current_edit(cwd: string, git: Git, commit: () => void) {
  const file = (name: string) => join(cwd, 'src/client', name)
  mkdirSync(join(cwd, 'src/client'), { recursive: true })
  for (let i = 0; i < 10; i++) writeFileSync(file('a' + i + '.test.ts'), '')
  writeFileSync(file('zoom.test.ts'), "import './zoom'")
  commit()
  const tests = () => {
    const args = [join(import.meta.dir, 'gate_feedback.ts'), '--plan']
    const plan = execFileSync(process.execPath, args, { cwd, encoding: 'utf8' })
    return plan.split('related unit files left')[0]!.split('\n')
  }
  const zoom = 'src/client/zoom.test.ts'
  expect(tests()).not.toContain(zoom)
  writeFileSync(file('zoom.ts'), 'export const zoom = 1')
  expect(tests()).toContain(zoom)
  git('add', 'src/client/zoom.ts')
  expect(tests()).toContain(zoom)
  commit()
  expect(tests()).toContain(zoom)
  writeFileSync(file('zoom.ts'), 'export const zoom = 2')
  expect(tests()).toContain(zoom)
}

test('the gate waits for all local commands and notices a concurrent edit', () => {
  repository(check_failed_command)
})

function check_failed_command(cwd: string, git: Git, commit: () => void) {
  git('remote', 'add', 'origin', join(cwd, 'no-remote'))
  const body = "import { test } from 'bun:test'\ntest('works', () => {})\n"
  const extra = ['src/tiger_style.test.ts', 'src/client/type.test.ts', 'src/docs/build.test.ts']
  for (const path of [...quick_files, ...extra]) {
    mkdirSync(join(cwd, path, '..'), { recursive: true })
    writeFileSync(join(cwd, path), body)
  }
  const scripts = { typecheck: 'bun types.ts', 'quick:controls': 'bun browser.ts' }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }))
  for (const name of ['types', 'browser']) {
    const body = "console.log('ran " + name + "')\n" +
      "if (process.env.FAIL === 'edit') await Bun.write('README.md', 'changed')\n" +
      "if (process.env.FAIL === '" + name + "') process.exit(9)\n"
    writeFileSync(join(cwd, name + '.ts'), body)
  }
  commit()
  const local = [process.execPath, join(import.meta.dir, 'gate_feedback.ts')]
  const pass = Bun.spawnSync(local, { cwd, env: { PATH: process.env.PATH } })
  expect(pass.success, pass.stderr.toString()).toBe(true)
  for (const [file, FAIL] of [['gate.ts', 'types'], ['gate_feedback.ts', 'browser']] as const) {
    const args = [process.execPath, join(import.meta.dir, file)]
    const check = Bun.spawnSync(args, { cwd, env: { PATH: process.env.PATH, FAIL } })
    expect(check.success).toBe(false)
    expect(check.stderr.toString()).toContain('Local checks failed before any push')
    expect(check.stdout.toString()).toContain('ran types')
    expect(check.stdout.toString().includes('ran browser')).toBe(file === 'gate_feedback.ts')
  }
  const gate = [process.execPath, join(import.meta.dir, 'gate.ts')]
  const edited = Bun.spawnSync(gate, { cwd, env: { PATH: process.env.PATH, FAIL: 'edit' } })
  expect(edited.success).toBe(false)
  expect(edited.stderr.toString()).toContain('Commit first')
  expect(edited.stderr.toString()).toContain('README.md')
}
