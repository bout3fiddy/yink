import { expect, test } from 'bun:test'
import { buildSync } from 'esbuild'
import { readFileSync } from 'node:fs'
import {
  changes_parse, verified_branch_linux, verified_main, verified_main_mac_only,
} from './gate_changes'
import { mac_jobs, main_jobs, simulation_shares } from './gate_report'
import { branch_plan, candidate, main_plan } from './gate_scope'
import {
  mac_unit_file, quick_files, run_pool, sim_unit_files, unit_command, unit_groups,
} from './gate_unit'

const plan = (...paths: string[]) => candidate(paths.map((path) => ({ path, edit: true })))

test('known words and ordinary unit tests still run the unit job', () => {
  expect(plan('AGENTS.md').scope).toBe('unit')
  expect(plan('docs/specs/a.md', 'src/client/board.test.ts').scope).toBe('unit')
  expect(plan('tests/guards.test.ts', 'src/server/http.test.ts').scope).toBe('unit')
})

test('the site and every changed standalone journey run together, once per file', () => {
  expect(plan('site/index.html').journeys).toEqual(['site'])
  const docs = plan('src/docs/pages/cli.ts', 'README.md', 'tests/site.e2e.ts')
  expect(docs.scope).toBe('focused')
  expect(docs.journeys).toEqual(['site'])
  expect(plan('src/site/worker.ts', 'wrangler.jsonc').journeys).toEqual(['site'])
  const work = ['tests/home_work.e2e.ts', 'src/site/worker.ts', 'tests/components.e2e.ts']
  expect(plan(...work).journeys).toEqual(['components', 'home_work', 'site'])
  expect(plan(...work)).toEqual(plan(...work.reverse()))
})

test('a screen change keeps all browser, benchmark and simulation jobs', () => {
  const views = ['src/client/home_work.css', 'src/client/project_page.tsx', 'src/client/chat.ts']
  for (const file of views) expect(plan(file, 'tests/home_work.e2e.ts').scope).toBe('web')
  expect(plan(...views, 'src/shared/held.ts').scope).toBe('full')
  expect(plan(...views, 'src/client/direct_line.ts').scope).toBe('full')
})

test('every local input of a non-browser integration stays on the full path', () => {
  const entryPoints = [
    'src/simulation/main.ts', 'src/simulation/gate.ts', 'src/simulation/simulation.test.ts',
    // What the simulation packs besides the page, which it runs after every change of a screen.
    'src/cli/main.ts', 'src/server/picture_copy_thread.ts', 'src/relay/worker.ts',
    'src/names/worker.ts', 'src/relay/handshake_e2e.test.ts', 'src/dev/test_preload.ts',
  ]
  const { metafile } = buildSync({
    entryPoints, bundle: true, packages: 'external', platform: 'node', format: 'esm',
    outdir: 'tmp/gate-inputs', write: false, metafile: true,
  })
  const inputs = Object.keys(metafile.inputs)
  expect(inputs).toContain('src/client/direct_line.ts')
  for (const path of inputs) expect(plan(path).scope, path).toBe('full')
  expect(plan('src/simulation/simulation.test.ts').scope).toBe('full')
  expect(plan('src/simulation/prng.test.ts').scope).toBe('unit')
})

test('app, infrastructure, shared plumbing and benchmarks get the whole gate', () => {
  for (const file of [
    'src/client/native_history.ts', 'src/server/board.ts', 'src/cli/main.ts', 'src/shared/held.ts',
    'src/relay/peer.ts', 'src/relay/handshake_e2e.test.ts', 'src/dev/gate.ts',
    'src/dev/board_speed.ts', 'src/dev/test_preload.ts', '.github/workflows/gate.yml',
    'src/simulation/main.ts', 'vite.config.ts', 'package.json', 'bun.lock', 'public/sw.js',
    'native/rtc/src/lib.rs', 'new/module.ts', 'new/unknown.md', 'tests/board_latency.e2e.ts',
    'tests/paired_open.e2e.ts', 'tests/fixtures/latency_board.ts', 'tests/whiteboard_board.ts',
    'tests/nested/foo.e2e.ts', 'tests/talk.e2e.ts', 'tests/canvas_video.e2e.ts',
    'tests/a\nscope=unit.e2e.ts', 'tests/Bad*.e2e.ts',
  ]) {
    expect(plan('README.md', 'tests/site.e2e.ts', file).scope, file).toBe('full')
  }
  expect(plan().scope).toBe('full')
  expect(candidate(null).scope).toBe('full')
  const many = ['a', 'b', 'c', 'd', 'e'].map((name) => 'tests/' + name + '.e2e.ts')
  expect(plan(...many).scope).toBe('full')
})

test('only an unambiguous modification to a regular file can narrow a branch', () => {
  const sha = '1'.repeat(40)
  const raw = (mode: string, kind: string, path: string) =>
    ':' + mode + ' ' + sha + ' ' + sha + ' ' + kind + '\0' + path + '\0'
  const edit = raw('100644 100644', 'M', 'tests/phone.e2e.ts')
  expect(candidate(changes_parse(edit)).journeys).toEqual(['phone'])
  for (const extra of [
    raw('120000 120000', 'M', 'README.md'), raw('100644 100755', 'M', 'AGENTS.md'),
    raw('100644 120000', 'T', 'AGENTS.md'), raw('100644 000000', 'D', 'tests/home.e2e.ts'),
    raw('000000 100644', 'A', 'tests/home.e2e.ts'), raw('100644 100644', 'R100', 'AGENTS.md'),
    raw('100644 100644', 'M', 'site/odd\nname'), edit.slice(0, -1), 'unreadable\0',
  ]) {
    expect(candidate(changes_parse(edit + extra)).scope).toBe('full')
  }
})

test('only the exact green main push can support a smaller plan', () => {
  const base = '1'.repeat(40)
  const run = {
    headSha: base, headBranch: 'main', event: 'push', status: 'completed', conclusion: 'success',
    jobs: main_jobs.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  }
  expect(verified_main(base, run)).toBe(true)
  for (const change of [
    { headSha: '2'.repeat(40) }, { headBranch: 'branch' }, { event: 'workflow_dispatch' },
    { conclusion: 'failure' }, { conclusion: 'cancelled' }, { status: 'in_progress' },
    { jobs: [] }, { jobs: run.jobs.slice(1) },
    { jobs: [...run.jobs, { name: 'extra', status: 'completed', conclusion: 'failure' }] },
  ]) expect(verified_main(base, { ...run, ...change })).toBe(false)
  const proposal = plan('tests/home_work.e2e.ts')
  expect(branch_plan(base, proposal, () => base, () => true)).toEqual(proposal)
  expect(branch_plan(base, proposal, () => base, () => false).scope).toBe('full')
  expect(branch_plan(base, proposal, () => 'stale', () => true).scope).toBe('full')
  expect(branch_plan(base, proposal, () => null, () => true).scope).toBe('full')
})

test('main reuses verified Linux branch runs only for exact commit and base', () => {
  const base = '1'.repeat(40)
  const sha = '2'.repeat(40)
  const step = (name: string) => ({ name, status: 'completed', conclusion: 'success' })
  const branch_full = {
    databaseId: 42, url: 'https://x/42', headSha: sha, headBranch: 'work', event: 'push',
    status: 'completed', conclusion: 'success',
    jobs: [
      {
        databaseId: 1, name: 'scope', status: 'completed', conclusion: 'success',
        steps: [step('Linux base ' + base), step('Linux plan full []')],
      },
      ...main_jobs.filter((name) => name !== 'scope' && !/Mac WebKit|^browser /.test(name))
        .map((name) => ({ databaseId: 2, name, status: 'completed', conclusion: 'success' })),
      ...Array.from({ length: 12 }, (_, i) => ({
        databaseId: 10 + i, name: `browser ${i + 1} of 12, Linux Chromium`,
        status: 'completed', conclusion: 'success',
      })),
    ],
  }
  expect(verified_branch_linux(sha, branch_full)).toBe(true)
  expect(main_plan(sha, base, () => true, () => branch_full, () => false)).toEqual({
    scope: 'mac-only', branch_run: '42', reason: 'Linux jobs passed in branch run 42',
  })
  // Different base, non-ancestor, or missing branch run fails closed to full.
  expect(main_plan(sha, '3'.repeat(40), () => true, () => branch_full, () => true).scope)
    .toBe('full')
  expect(main_plan(sha, base, () => false, () => branch_full, () => true).scope).toBe('full')
  expect(main_plan(sha, base, () => true, () => null, () => true).scope).toBe('full')
  // A narrowed branch run additionally requires the previous main commit to be verified.
  const branch_unit = {
    ...branch_full,
    jobs: [
      {
        databaseId: 1, name: 'scope', status: 'completed', conclusion: 'success',
        steps: [step('Linux base ' + base), step('Linux plan unit []')],
      },
      { databaseId: 2, name: 'unit, ubuntu-24.04', status: 'completed', conclusion: 'success' },
    ],
  }
  expect(verified_branch_linux(sha, branch_unit)).toBe(true)
  expect(main_plan(sha, base, () => true, () => branch_unit, () => false).scope).toBe('full')
  expect(main_plan(sha, base, () => true, () => branch_unit, () => true).scope).toBe('mac-only')

  const main_mac = {
    headSha: sha, headBranch: 'main', event: 'push', status: 'completed', conclusion: 'success',
    jobs: [
      {
        name: 'scope', status: 'completed', conclusion: 'success',
        steps: [step('Main plan mac-only 42')],
      },
      ...mac_jobs.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
    ],
  }
  expect(verified_main_mac_only(sha, main_mac)).toBe('42')
  expect(verified_main(sha, main_mac)).toBe(false)
})

test('the workflow runs all application checks for web, and skips verified Linux on main', () => {
  const workflow = Bun.YAML.parse(readFileSync('.github/workflows/gate.yml', 'utf8')) as {
    jobs: Record<string, {
      if?: string; env: { GATE_FULL: string }; strategy?: { matrix: { shard: unknown } }
    }>
  }
  const { jobs } = workflow
  expect(jobs.unit!.if).toBe("needs.scope.outputs.scope != 'mac-only'")
  expect(jobs.scope!.env.GATE_FULL).toContain("github.event_name != 'push'")
  expect(jobs.scope!.env.GATE_FULL).toContain(
    "startsWith(github.event.head_commit.message, 'Release ')",
  )
  expect(jobs.browser_mac!.if).toContain("github.ref == 'refs/heads/main' || inputs.mac")
  const web = "needs.scope.outputs.scope != 'mac-only' && needs.scope.outputs.scope != 'unit' && " +
    "needs.scope.outputs.scope != 'focused'"
  const full = web + " && needs.scope.outputs.scope != 'web'"
  for (const job of ['rust', 'handshake']) {
    expect(jobs[job]!.if?.replace(/\s+/g, ' ').trim()).toBe(full)
  }
  for (const job of ['benchmark', 'browser', 'simulate_tests', 'simulate']) {
    expect(jobs[job]!.if?.replace(/\s+/g, ' ').trim()).toBe(web)
  }
  expect(jobs.simulate_result!.if?.replace(/\s+/g, ' ').trim()).toBe('!cancelled() && ' + web)
  const shares = Array.from({ length: simulation_shares }, (_, at) => at + 1)
  expect(jobs.simulate!.strategy?.matrix.shard).toEqual(shares)
  expect(jobs.focused!.if).toBe("needs.scope.outputs.scope == 'focused'")
})

test('every test belongs to one process, including tests in new directories', () => {
  const files = [
    'src/cli/cli.test.ts', 'tests/guards.test.ts', 'src/client/chat_message.test.tsx',
    'src/server/direct_simulation.test.ts', 'new/code.spec.js', 'test/new_test.mjs',
  ]
  const all = [...files, 'tests/pages.e2e.ts', 'src/server/http_latest.ts', 'tools/test.py']
  const groups = unit_groups(all)
  expect(groups.flat().sort()).toEqual(files.map((file) => './' + file).sort())
  expect(groups[0]).toEqual(['./src/cli/cli.test.ts'])
  expect(groups[1]).toEqual(['./tests/guards.test.ts'])
  expect(groups[2]).toEqual(['./src/server/direct_simulation.test.ts'])
  const timed = unit_groups([...all, 'src/server/canvas_push.test.ts'])
  expect(timed.at(-1)).toEqual(['./src/server/canvas_push.test.ts'])
  expect(timed.slice(0, -1)).toEqual(groups.slice(0, -1))
  expect(groups.at(-1)).toEqual([])
})

test('a new test file moves no other into another group', () => {
  const names = Array.from({ length: 40 }, (_, at) => `file_${at}.test.ts`)
  const files = ['client', 'server', 'shared'].flatMap((part) =>
    names.map((name) => `src/${part}/${name}`))
  const before = unit_groups(files)
  const added = files.map((file) => file.replace('file_1.', 'a_new_one.'))
  const after = unit_groups([...new Set([...files, ...added])].sort())
  const known = new Set(files.map((file) => './' + file))
  expect(after.map((group) => group.filter((file) => known.has(file)).sort()))
    .toEqual(before.map((group) => [...group].sort()))
  expect(before.filter((group) => group.length > 10)).toHaveLength(6)
})

test('the first result moves tests forward exactly once, including new files in the rest', () => {
  const files = [
    ...quick_files, ...sim_unit_files, 'src/simulation/prng.test.ts', 'src/server/http.test.ts',
    'tests/new.test.ts', 'src/client/another.spec.ts', 'new/os_check.test.ts', 'main.ts',
  ]
  const full = unit_groups(files).flat().sort()
  const early = quick_files.map((file) => './' + file)
  const sim = sim_unit_files.map((file) => './' + file)
  const rest = unit_groups(files, 'remaining').flat()
  expect([...early, ...sim, ...rest].sort()).toEqual(full)
  expect(rest).not.toContain('./src/simulation/simulation.test.ts')
  expect(rest).toContain('./tests/new.test.ts')
  expect(rest).toContain('./src/client/another.spec.ts')
  expect(early).toContain('./tests/transitions.test.ts')
  expect(early).toContain('./tests/services.test.ts')
  expect(() => unit_groups(files.slice(1), 'remaining')).toThrow('Missing')

  const mac = unit_groups(files, 'mac').flat()
  expect(mac).not.toContain('./src/simulation/prng.test.ts')
  expect(mac).toContain('./src/server/http.test.ts')
  expect(mac).toContain('./tests/new.test.ts')
  expect(mac).toContain('./new/os_check.test.ts')
  expect(mac).not.toContain('./src/client/another.spec.ts')
  expect(mac).not.toContain('./src/simulation/simulation.test.ts')
  expect(mac_unit_file('src/shared/ink.test.ts')).toBe(false)
  expect(mac_unit_file('src/relay/rtc_trial.test.ts')).toBe(true)
})

test('run_pool bounds concurrency and preserves order across chunks', async () => {
  let active = 0
  let peak = 0
  const results = await run_pool([1, 2, 3, 4, 5], 2, async (n) => {
    active += 1
    peak = Math.max(peak, active)
    await Bun.sleep(5)
    active -= 1
    return n * 10
  })
  expect(peak).toBe(2)
  expect(results).toEqual([10, 20, 30, 40, 50])
})

test('unit groups side by side draw ports from separate sets', () => {
  const groups = unit_groups([...quick_files, 'src/a.test.ts'])
  const lanes = groups.map((_, n) => unit_command(['./a.test.ts'], n).env.TEST_PARALLEL_INDEX)
  // Sixteen sets: see board_port.
  expect(groups.length).toBeLessThanOrEqual(16)
  expect(new Set(lanes).size).toBe(groups.length)
})
