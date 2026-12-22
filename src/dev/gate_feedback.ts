// Cheap local feedback, never evidence to omit a CI check. Imports do not describe
// what a browser loads over HTTP, a process launches or a test reads from disk.
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import { branch_changes, main_base } from './gate_changes'
import { git, stop } from './gate_github'
import { candidate, sim_affected } from './gate_scope'
import { quick_files, sim_unit_files, unit_command, unit_file } from './gate_unit'
import { nice_command, with_sim_queue } from './sim_queue'

const style = ['src/tiger_style.test.ts', 'src/client/type.test.ts']
// Keep expensive suites (real CLI processes, full simulations, listeners) on
// GitHub. Include the small tests of their inputs, even outside src/client.
const small = [
  /^src\/(client|shared|dev|docs|site|names)\/\w+\.test\.tsx?$/,
  /^src\/server\/(agents_\w+|approval_\w+|chat\w*|crop_images)\.test\.ts$/,
  /^src\/cli\/(board_map|board_context|agent_host_\w+|features_kept|drawer_core)\.test\.ts$/,
  /^src\/simulation\/prng\.test\.ts$/,
  /^tests\/latency(_\w+)?\.test\.ts$/,
]
const journey = /\.e2e\.ts$/i
const component = /^(src\/client\/|tests\/(fixtures\/)?component)/
const extra_max = 8
const ts = new Bun.Transpiler({ loader: 'ts' })
const tsx = new Bun.Transpiler({ loader: 'tsx' })

function imports(file: string, text: string) {
  const loader = file.endsWith('.tsx') ? tsx : ts
  try {
    return loader.scan(text).imports
  } catch (cause) {
    throw new Error('Cannot read imports in ' + file, { cause })
  }
}

function dependants(sources: Map<string, string>) {
  const users = new Map<string, string[]>()
  for (const [file, text] of sources) {
    for (const { path } of imports(file, text)) {
      if (!path.startsWith('.')) continue
      const stem = join(dirname(file), path)
      const input = [stem, stem + '.ts', stem + '.tsx'].find((name) => sources.has(name))
      if (!input) continue
      const list = users.get(input) ?? []
      list.push(file)
      users.set(input, list)
    }
  }
  return users
}

// Follow direct users first, then their users. Cycles and multiple paths to
// the same test add it only once. Unresolved edges cannot narrow the GitHub gate.
export function nearby(
  changed: string[], sources: Map<string, string>, users = dependants(sources),
) {
  const reached = new Set(changed)
  for (const file of reached) {
    for (const user of users.get(file) ?? []) reached.add(user)
  }
  return [...reached].filter((path) => sources.has(path) &&
    (unit_file(path) || journey.test(path)))
}

export function feedback(changed: string[], sources: Map<string, string>, recent: string[] = []) {
  const always = new Set([...style, ...quick_files])
  const users = dependants(sources)
  function readers(paths: string[]) {
    const files = new Set<string>()
    // The docs tests read pages, the site assets and the command list by name.
    if (paths.some((path) => /^(src\/(docs|cli)|site)\//.test(path))) {
      files.add('src/docs/build.test.ts')
    }
    for (const file of nearby(paths, sources, users)) if (!always.has(file)) files.add(file)
    return [...files]
  }
  const take = (files: string[]) =>
    files.filter((file) => small.some((test) => test.test(file))).slice(0, extra_max)
  const related = readers(changed)
  // On a long branch, old edits can take all eight slots. Keep those tests
  // and add the ones the current edit would get if it were the only change.
  const branch = take(related)
  const paths = new Set(changed)
  const current = readers(recent.filter((file) => paths.has(file)))
  const extra = [...new Set([...branch, ...take(current)])]
  const deferred = related.filter((file) => unit_file(file) && !extra.includes(file))
  const journeys = related.filter((file) => journey.test(file))
  const controls = changed.some((path) => component.test(path))
  return { tests: [...always, ...extra], extra, controls, deferred, journeys }
}

function sources_read(local: boolean) {
  const args = ['ls-files', '-t', '-z', '--cached']
  if (local) args.push('--others', '--exclude-standard')
  // -t tags each untracked file with "? ". Include non-source files too:
  // they can require a full gate even though they have no imports.
  const names = git(args).split('\0').filter(Boolean)
  const untracked = local ? names.filter((s) => s.startsWith('? ')).map((s) => s.slice(2))
    : undefined
  const sources = new Map<string, string>()
  for (const file of names.map((s) => s.slice(2)).sort()) {
    if (!/^((src|tests)\/[\w./-]+|vite\.config)\.tsx?$/.test(file)) continue
    try {
      if (lstatSync(file).isFile()) sources.set(file, readFileSync(file, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return { sources, untracked }
}

// TypeScript tracks dependencies and diagnostics across edits in this worktree.
// The GitHub compiler always starts fresh, without this local build information.
export function local_commands(paths: string[], controls: boolean, local: boolean) {
  const commands: string[][] = []
  if (!paths.length || paths.some((path) => !path.endsWith('.md'))) {
    commands.push(['typecheck', '--incremental', '--tsBuildInfoFile', 'tmp/gate.tsbuildinfo'])
  }
  if (local && controls) commands.push(['quick:controls'])
  return commands
}

export function sim_stage(paths: string[], local: boolean): 'none' | 'unit' | 'full' {
  if (!sim_affected(paths)) return 'none'
  return local ? 'unit' : 'full'
}

async function run_local_sim(stage: 'unit' | 'full'): Promise<boolean> {
  const files = sim_unit_files.filter((file) => existsSync(file)).map((file) => './' + file)
  if (!files.length) return true
  return with_sim_queue(async () => {
    const unit = unit_command(files)
    const test = Bun.spawn({
      cmd: nice_command(unit.cmd), env: unit.env, stdout: 'pipe', stderr: 'pipe',
    })
    const code = await test.exited
    if (code !== 0) {
      const out = await new Response(test.stdout).text() + await new Response(test.stderr).text()
      console.error(out)
      return false
    }
    if (stage !== 'full' || !existsSync('src/simulation/main.ts')) return true
    const jobs = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))
    console.log(`Local simulation: 1,000 seeds (SIM_JOBS=${jobs}, nice)`)
    const seed = Bun.spawn({
      cmd: nice_command([process.execPath, 'run', 'simulate', '0', '1000']),
      env: { ...process.env, SIM_JOBS: String(jobs) },
      stdout: 'inherit', stderr: 'inherit',
    })
    return (await seed.exited) === 0
  })
}

export async function check_changes(mode: 'push' | 'plan' | 'local') {
  const base = main_base()
  const local = mode !== 'push'
  const { sources, untracked } = sources_read(local)
  const changes = branch_changes(base ?? 'HEAD', untracked)
  const paths = changes?.map((change) => change.path) ?? []
  const edits = !local ? [] : base ? branch_changes('HEAD', untracked) : changes
  const recent = edits?.length ? edits : branch_changes('HEAD^')
  const checks = feedback(paths, sources, recent?.map((edit) => edit.path))
  const plan = candidate(base ? changes : null)
  const sim = sim_stage(paths, local)
  const focus = plan.journeys.length ? ' (' + plan.journeys.join(', ') + ')' : ''
  console.log('Branch estimate:', plan.scope + focus, '—', plan.reason)
  if (mode === 'plan' && base && plan.scope === 'full') {
    const first = changes?.find((change) => candidate([change]).scope === 'full')
    if (first) console.log('First file requiring all checks:', JSON.stringify(first.path))
  }
  console.log('GitHub checks the base and can require the full gate.')
  console.log('Local: style, quick and', checks.extra.length, 'related files')
  const commands = local_commands(paths, checks.controls, local)
  for (const command of commands) console.log('Local command:', command[0])
  if (sim !== 'none') {
    const detail = sim === 'full' ? 'simulation.test.ts + 1,000 seeds' : 'simulation.test.ts'
    console.log('Local simulation:', detail)
  }
  if (mode === 'plan') console.log(checks.tests.join('\n'))
  if (checks.deferred.length) {
    console.log(checks.deferred.length, 'related unit files left to CI')
    if (mode === 'plan') console.log(checks.deferred.join('\n'))
  }
  if (mode === 'plan' && checks.journeys.length) {
    console.log('Browser files found by edits and imports only (not exhaustive):')
    console.log(checks.journeys.join('\n'))
  }
  if (mode === 'plan') return
  for (const file of checks.tests) {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) stop('Missing local test ' + file)
  }
  const files = checks.tests.map((file) => './' + file)
  // Overlap compiler startup and any browser queue wait with the small tests.
  // Show a fault as it happens, then reap every process before a push or exit.
  const others = commands.map((args) => Bun.spawn(['bun', 'run', ...args], {
    stdout: 'inherit', stderr: 'inherit',
  }))
  const result = Bun.spawnSync(unit_command(files))
  if (!result.success) console.error(result.stdout.toString() + result.stderr.toString())
  const codes = await Promise.all(others.map((child) => child.exited))
  if (!result.success || codes.some((code) => code !== 0)) {
    stop('Local checks failed before any push.')
  }
  if (sim !== 'none' && !(await run_local_sim(sim))) {
    stop('Local simulation failed before any push.')
  }
  console.log('Local checks passed. The GitHub gate is still required.')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--plan')) {
    stop('Usage: bun run affected [--plan]')
  }
  await check_changes(args.length ? 'plan' : 'local')
}
