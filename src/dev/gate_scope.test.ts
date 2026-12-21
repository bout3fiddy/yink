import { expect, test } from 'bun:test'
import { buildSync } from 'esbuild'
import { readFileSync } from 'node:fs'
import { changes_parse, verified_main } from './gate_changes'
import { main_jobs } from './gate_report'
import { branch_plan, candidate } from './gate_scope'
import { quick_files, run_pool, unit_groups } from './gate_unit'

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

test('a screen change keeps all browser and benchmark jobs', () => {
  const views = ['src/client/home_work.css', 'src/client/project_page.tsx', 'src/client/chat.ts']
  for (const file of views) expect(plan(file, 'tests/home_work.e2e.ts').scope).toBe('web')
  expect(plan(...views, 'src/shared/held.ts').scope).toBe('full')
  expect(plan(...views, 'src/client/direct_line.ts').scope).toBe('full')
})

test('every local input of a non-browser integration stays on the full path', () => {
  const entryPoints = [
    'src/simulation/main.ts', 'src/relay/handshake_e2e.test.ts', 'src/relay/worker.ts',
    'src/dev/test_preload.ts',
  ]
  const { metafile } = buildSync({
    entryPoints, bundle: true, packages: 'external', platform: 'node', format: 'esm',
    outdir: 'tmp/gate-inputs', write: false, metafile: true,
  })
  const inputs = Object.keys(metafile.inputs)
  expect(inputs).toContain('src/client/drawing_uploader.ts')
  expect(inputs).toContain('src/client/direct_line.ts')
  for (const path of inputs) expect(plan(path).scope, path).toBe('full')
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

test('the workflow runs all application checks for web, and everything on main', () => {
  const workflow = Bun.YAML.parse(readFileSync('.github/workflows/gate.yml', 'utf8')) as {
    jobs: Record<string, { if?: string; env: { GATE_FULL: string } }>
  }
  const { jobs } = workflow
  expect(jobs.unit!.if).toBeUndefined()
  expect(jobs.scope!.env.GATE_FULL).toContain(
    "github.ref == 'refs/heads/main' || github.event_name != 'push'",
  )
  expect(jobs.browser_mac!.if).toContain("github.ref == 'refs/heads/main' || inputs.mac")
  const web = "needs.scope.outputs.scope != 'unit' && needs.scope.outputs.scope != 'focused'"
  const full = web + " && needs.scope.outputs.scope != 'web'"
  for (const job of ['rust', 'simulate', 'handshake']) expect(jobs[job]!.if).toBe(full)
  for (const job of ['benchmark', 'browser']) expect(jobs[job]!.if).toBe(web)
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

test('the first result moves tests forward exactly once, including new files in the rest', () => {
  const files = [...quick_files, 'tests/new.test.ts', 'src/client/another.spec.ts', 'main.ts']
  const full = unit_groups(files).flat().sort()
  const early = quick_files.map((file) => './' + file)
  const rest = unit_groups(files, 'remaining').flat()
  expect([...early, ...rest].sort()).toEqual(full)
  expect(rest).toEqual(['./tests/new.test.ts', './src/client/another.spec.ts'])
  expect(early).toContain('./tests/transitions.test.ts')
  expect(early).toContain('./tests/services.test.ts')
  expect(() => unit_groups(files.slice(1), 'remaining')).toThrow('Missing')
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
