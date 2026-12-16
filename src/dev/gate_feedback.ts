// Cheap local feedback, never evidence to omit a CI check. Imports do not describe
// what a browser loads over HTTP, a process launches or a test reads from disk.
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { branch_changes, main_base } from './gate_changes'
import { git, stop } from './gate_github'
import { candidate } from './gate_scope'
import { quick_files, unit_command } from './gate_unit'

const style = ['src/tiger_style.test.ts', 'src/client/type.test.ts']
const local_test = /^src\/(client|shared|dev|docs|site|names)\/\w+\.test\.tsx?$/
const services = /^src\/server\/(agents_\w+|approval_\w+|chat\w*)\.test\.ts$/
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

// Follow direct users first, then their users. Cycles and multiple paths to
// the same test add it only once. Unresolved edges cannot narrow the GitHub gate.
export function nearby(changed: string[], sources: Map<string, string>) {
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
  const reached = new Set(changed)
  for (const file of reached) {
    for (const user of users.get(file) ?? []) reached.add(user)
  }
  return [...reached].filter((path) => sources.has(path) &&
    (local_test.test(path) || services.test(path)))
}

export function feedback(changed: string[], sources: Map<string, string>) {
  const always = new Set([...style, ...quick_files])
  const readers = new Set<string>()
  // The docs tests read pages, the site assets and the command list by name.
  if (changed.some((path) => /^(src\/(docs|cli)|site)\//.test(path))) {
    readers.add('src/docs/build.test.ts')
  }
  for (const file of nearby(changed, sources)) if (!always.has(file)) readers.add(file)
  const related = [...readers]
  const extra = related.slice(0, extra_max)
  const controls = changed.some((path) => component.test(path))
  return { tests: [...always, ...extra], extra, controls, deferred: related.length - extra.length }
}

function sources_read(local: boolean) {
  const args = ['ls-files', '-z', '--cached']
  if (local) args.push('--others', '--exclude-standard')
  const sources = new Map<string, string>()
  for (const file of git([...args, '--', 'src']).split('\0').sort()) {
    if (!/^src\/[\w./-]+\.tsx?$/.test(file)) continue
    try {
      if (lstatSync(file).isFile()) sources.set(file, readFileSync(file, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return sources
}

export function check_changes(mode: 'push' | 'plan' | 'local') {
  const base = main_base()
  const changes = branch_changes(base ?? 'HEAD', mode !== 'push')
  const paths = changes?.map((change) => change.path) ?? []
  const checks = feedback(paths, sources_read(mode !== 'push'))
  const plan = candidate(base ? changes : null)
  const focus = plan.journeys.length ? ' (' + plan.journeys.join(', ') + ')' : ''
  console.log('Branch estimate:', plan.scope + focus, '—', plan.reason)
  console.log('GitHub checks the base and can require the full gate.')
  console.log('Local: style, quick and', checks.extra.length, 'related files')
  if (mode === 'plan') console.log(checks.tests.join('\n'))
  if (checks.deferred) console.log(checks.deferred, 'more related files left to CI')
  if (checks.controls && mode !== 'push') console.log('Chromium: quick:controls')
  if (mode === 'plan') return
  for (const file of checks.tests) {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) stop('Missing local test ' + file)
  }
  const files = checks.tests.map((file) => './' + file)
  const result = Bun.spawnSync(unit_command(files))
  if (!result.success) {
    stop('Local checks failed before any push.\n' + result.stdout + result.stderr)
  }
  if (mode === 'local' && checks.controls) {
    const browser = Bun.spawnSync(['bun', 'run', 'quick:controls'], {
      stdout: 'inherit', stderr: 'inherit',
    })
    if (!browser.success) stop('Local Chromium controls failed.')
  }
  console.log('Local checks passed. The GitHub gate is still required.')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--plan')) {
    stop('Usage: bun run affected [--plan]')
  }
  check_changes(args.length ? 'plan' : 'local')
}
