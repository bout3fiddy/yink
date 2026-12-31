import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { branch_changes, main_base } from './gate_changes'
import { git, stop } from './gate_github'
import { candidate } from './gate_scope'
import { quick_files, unit_command, unit_file } from './gate_unit'

const style = ['src/tiger_style.test.ts', 'src/client/type.test.ts']
const small = [
  /^src\/(client|shared|dev|docs|site|names)\/\w+\.test\.tsx?$/,
  /^src\/server\/(agents_\w+|approval_\w+|chat\w*|crop_images)\.test\.ts$/,
  /^src\/cli\/(board_map|board_context|agent_host_\w+|features_kept|drawer_core)\.test\.ts$/,
  /^src\/simulation\/(prng|gate)\.test\.ts$/,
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

export function edit_tests(changed: string[], sources: Map<string, string>) {
  const beside = new Set(changed.map((path) => path.replace(/\.tsx?$/, '')))
  const related = nearby(changed, sources).filter((file) => unit_file(file))
  const first = related.filter((file) =>
    changed.includes(file) || beside.has(file.replace(/\.test\.tsx?$/, '')))
  const near = related.filter((file) =>
    !first.includes(file) && small.some((test) => test.test(file)))
  return [...first, ...near.slice(0, extra_max)].filter((file) => !style.includes(file))
}

export function feedback(changed: string[], sources: Map<string, string>, recent: string[] = []) {
  const always = new Set([...style, ...quick_files])
  const users = dependants(sources)
  function readers(paths: string[]) {
    const files = new Set<string>()
    if (paths.some((path) => /^(src\/(docs|cli)|site)\//.test(path))) {
      files.add('src/docs/build.test.ts')
    }
    for (const file of nearby(paths, sources, users)) if (!always.has(file)) files.add(file)
    return [...files]
  }
  const take = (files: string[]) =>
    files.filter((file) => small.some((test) => test.test(file))).slice(0, extra_max)
  const related = readers(changed)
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

export function local_commands(paths: string[], controls: boolean, local: boolean) {
  const commands: string[][] = []
  if (!paths.length || paths.some((path) => !path.endsWith('.md'))) {
    commands.push(['typecheck'])
  }
  if (local && controls) commands.push(['quick:controls'])
  return commands
}

export async function check_edit() {
  const { sources, untracked } = sources_read(true)
  const edits = branch_changes('HEAD', untracked)
  const changes = edits?.length ? edits : branch_changes('HEAD^')
  if (!changes) stop('Git cannot say what changed.')
  const tests = edit_tests(changes.map((change) => change.path), sources)
  const checks = [
    { name: 'types', cmd: ['bun', 'run', 'typecheck'] },
    { name: 'style', ...unit_command(style.map((file) => './' + file)) },
  ]
  if (tests.length) {
    checks.push({ name: 'tests', ...unit_command(tests.map((file) => './' + file)) })
  }
  const failed = await Promise.all(checks.map(async ({ name, ...check }) => {
    const child = Bun.spawn({ ...check, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    if (code === 0) return false
    console.error(name + ' failed\n' + (out + err).replace(/^\(pass\).*\n/gm, '').trim())
    return true
  }))
  console.log('Tests run:', tests.join(' ') || 'none beside this change')
  if (failed.includes(true)) stop('Fix these before you hand in the change.')
  console.log('Types, style and nearby tests passed.')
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
  const others = commands.map((args) => Bun.spawn(['bun', 'run', ...args], {
    stdout: 'inherit', stderr: 'inherit',
  }))
  const result = Bun.spawnSync(unit_command(files))
  if (!result.success) console.error(result.stdout.toString() + result.stderr.toString())
  const codes = await Promise.all(others.map((child) => child.exited))
  if (!result.success || codes.some((code) => code !== 0)) {
    stop('Local checks failed before any push.')
  }
  console.log('Local checks passed. The GitHub gate is still required.')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--plan' && args[0] !== '--edit')) {
    stop('Usage: bun run affected [--plan], or bun run check')
  }
  if (args[0] === '--edit') await check_edit()
  else await check_changes(args.length ? 'plan' : 'local')
}
