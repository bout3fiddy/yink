// The mechanical parts of TigerStyle, enforced: a limit on line length, a limit on function
// length, snake_case file names, and a floor on assertion density where the invariants live.
// What cannot be checked by a machine (naming, comments that say why) is left to review.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const line_columns_max = 100
const function_lines_max = 70
// The agent and native host changes bring the checked tree to 802 source files.
const files_count_max = 1000
// TigerStyle asks for two assertions per function on average. The server and shared code hold
// the system's invariants, so that is where the density is measured.
const assertions_per_function_min = 2

const root = path.resolve(import.meta.dir)
const files = [...new Bun.Glob('**/*.{ts,tsx,css}').scanSync(root)].sort()
// Board benchmarks and their fixtures are maintained code too. Use the same
// line and function bounds without walking dependencies or generated reports.
const probes = new Bun.Glob(
  '**/{latency*,board_latency*,paired_open*,phone_line,real_board,rtc*}.ts',
)
const checked = files.concat(
  [...probes.scanSync(path.join(root, '../tests'))].map((file) => '../tests/' + file),
)

function source_parse(file: string): ts.SourceFile {
  const text = fs.readFileSync(path.join(root, file), 'utf8')
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
}

// Visits every node without recursion: an explicit stack, bounded by the size of the file.
function nodes_visit(source: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const pending: ts.Node[] = [source]
  while (pending.length > 0) {
    const node = pending.pop() as ts.Node
    visit(node)
    node.forEachChild((child) => {
      pending.push(child)
    })
  }
}

test('there are source files to check', () => {
  expect(files.length).toBeGreaterThan(10)
  expect(files.length).toBeLessThan(files_count_max)
})

test(`no line is longer than ${line_columns_max} columns`, () => {
  const long: string[] = []
  for (const file of checked) {
    fs.readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, index) => {
      if (line.length > line_columns_max) long.push(`${file}:${index + 1} (${line.length})`)
    })
  }
  expect(long).toEqual([])
})

test(`no function is longer than ${function_lines_max} lines`, () => {
  const long: string[] = []
  for (const file of checked.filter((name) => !name.endsWith('.css'))) {
    const source = source_parse(file)
    nodes_visit(source, (node) => {
      if (!ts.isFunctionLike(node)) return
      const first = source.getLineAndCharacterOfPosition(node.getStart()).line
      const last = source.getLineAndCharacterOfPosition(node.getEnd()).line
      const lines = last - first + 1
      if (lines > function_lines_max) long.push(`${file}:${first + 1} (${lines} lines)`)
    })
  }
  expect(long).toEqual([])
})

test('file names are snake_case', () => {
  const misnamed = files.filter((file) => !/^[a-z0-9_/]+(\.test)?\.(ts|tsx|css)$/.test(file))
  expect(misnamed).toEqual([])
})

// The sync-core tests deliberately exercise overlapping updates. Server writes must
// decide and commit in one turn, without the wait inside the library's updater.
test('production server code never calls updateStore', () => {
  const calls: string[] = []
  for (const file of files) {
    if (!/^server\/.*\.tsx?$/.test(file) || file.includes('.test.')) continue
    if (!fs.readFileSync(path.join(root, file), 'utf8').includes('updateStore')) continue
    const source = source_parse(file)
    nodes_visit(source, (node) => {
      if (!ts.isCallExpression(node)) return
      const target = node.expression
      if (ts.isPropertyAccessExpression(target)) {
        if (target.name.text !== 'updateStore') return
      } else if (ts.isElementAccessExpression(target)) {
        const name = target.argumentExpression
        if (!ts.isStringLiteralLike(name) || name.text !== 'updateStore') return
      } else return
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line
      calls.push(`${file}:${line + 1}`)
    })
  }
  expect(calls).toEqual([])
})

test('the server and shared code average two assertions per function', () => {
  let assertions_count = 0
  let functions_count = 0
  for (const file of files) {
    if (!/^(server|shared)\//.test(file) || file.includes('.test.')) continue
    const source = source_parse(file)
    nodes_visit(source, (node) => {
      if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) functions_count += 1
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'assert') {
        assertions_count += 1
      }
    })
  }
  const density = assertions_count / functions_count
  console.log(`assertions ${assertions_count}, functions ${functions_count}: ${density.toFixed(2)}`)
  expect(density).toBeGreaterThanOrEqual(assertions_per_function_min)
})

type RawPortKind = 'clock' | 'timer' | 'file'
type PortCounts = Partial<Record<RawPortKind | 'file_use', number>>

// The declared ports: only each port's own capability is allowed raw inside it.
const port_files: Record<string, readonly RawPortKind[]> = {
  'shared/time.ts': ['clock', 'timer'],
  'server/storage.ts': ['file'],
  'server/approval_journal.ts': ['file'],
}

// Existing raw clock, timer and file calls outside the ports. This list may only shrink:
// adding a new raw call or leaving a removed exception listed both fail the gate.
// The clock-sensitive lease, expiry and ordering paths (http_guest_gate.ts, and clock calls
// in http.ts, http_agents.ts and server_run.ts) are intentionally omitted so they move onto
// the passed-in Time port.
const port_exceptions: Record<string, PortCounts> = {
  'relay/app_publish.ts': { file: 1, file_use: 2 },
  'server/agent_models.ts': { file: 1, file_use: 1 },
  'server/agent_sleep.ts': { file: 1, file_use: 6 },
  'server/agents_asleep.ts': { file: 1, file_use: 2 },
  'server/agents_config.ts': { file: 1, file_use: 6 },
  'server/canvas_license.ts': { file: 1, file_use: 2 },
  'server/direct_log.ts': { file: 1, file_use: 4 },
  'server/direct_tally.ts': { file: 1, file_use: 3 },
  'server/http.ts': { file: 1, file_use: 2 },
  'server/http_agents.ts': { file: 1, file_use: 1 },
  'server/http_settings.ts': { file: 1, file_use: 10 },
  'server/local_wake.ts': { timer: 2 },
  'server/own_https_fixture.ts': { file: 1, file_use: 4 },
  'server/own_name.ts': { file: 1, file_use: 6 },
  'server/receiver_endpoint.ts': { file: 1, file_use: 5 },
  'server/rtc.ts': { timer: 2 },
  'server/server_run.ts': { file: 1, file_use: 2 },
  'server/server_state.ts': { file: 1, file_use: 5 },
  'server/site_license.ts': { file: 1, file_use: 3 },
  'server/socket_wire.ts': { timer: 2 },
  'server/tailnet.ts': { file: 1, file_use: 1 },
  'server/telemetry_store.ts': { file: 1, file_use: 5 },
}

const global_roots = new Set(['globalThis', 'window', 'global'])
const timer_names = new Set([
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
])
const fs_modules = new Set(['node:fs', 'node:fs/promises', 'fs', 'fs/promises'])

function global_ref(expr: ts.Expression, name: string): boolean {
  if (ts.isIdentifier(expr)) return expr.text === name
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    global_roots.has(expr.expression.text) &&
    expr.name.text === name
  )
}

function member_of(node: ts.PropertyAccessExpression, owner: string, prop: string): boolean {
  return node.name.text === prop && global_ref(node.expression, owner)
}

function is_bare_value_identifier(node: ts.Identifier): boolean {
  const parent = node.parent
  if (parent === undefined) return true
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent)) &&
    parent.name === node
  ) {
    return false
  }
  return true
}

function raw_port_kind(node: ts.Node): RawPortKind | null {
  if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
    if (ts.isStringLiteral(node.moduleSpecifier) && fs_modules.has(node.moduleSpecifier.text)) {
      return 'file'
    }
  }
  if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
    if (ts.isStringLiteral(node.moduleSpecifier) && fs_modules.has(node.moduleSpecifier.text)) {
      return 'file'
    }
  }
  if (ts.isCallExpression(node)) {
    if (global_ref(node.expression, 'Date')) return 'clock'
    const loader =
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require')
    const first = node.arguments[0]
    if (loader && first && ts.isStringLiteral(first) && fs_modules.has(first.text)) return 'file'
  }
  if (ts.isNewExpression(node)) {
    if (global_ref(node.expression, 'Date') && (node.arguments?.length ?? 0) === 0) return 'clock'
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (
      member_of(node, 'Date', 'now') ||
      member_of(node, 'performance', 'now') ||
      member_of(node, 'process', 'hrtime') ||
      member_of(node, 'Bun', 'nanoseconds')
    ) {
      return 'clock'
    }
    if (member_of(node, 'AbortSignal', 'timeout') || member_of(node, 'Bun', 'sleep')) {
      return 'timer'
    }
    if (member_of(node, 'Bun', 'file') || member_of(node, 'Bun', 'write')) return 'file'
    if (
      ts.isIdentifier(node.expression) &&
      global_roots.has(node.expression.text) &&
      timer_names.has(node.name.text)
    ) {
      return 'timer'
    }
  }
  if (ts.isIdentifier(node) && timer_names.has(node.text) && is_bare_value_identifier(node)) {
    return 'timer'
  }
  return null
}

// Also count calls through an existing import. A new read in an exception file must fail
// even when it needs no new import.
function file_bindings(source: ts.SourceFile) {
  const names = new Set<string>()
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !node.importClause || node.importClause.isTypeOnly) {
      continue
    }
    if (!ts.isStringLiteral(node.moduleSpecifier) || !fs_modules.has(node.moduleSpecifier.text)) {
      continue
    }
    const { name, namedBindings } = node.importClause
    if (name) names.add(name.text)
    if (!namedBindings) continue
    if (ts.isNamespaceImport(namedBindings)) names.add(namedBindings.name.text)
    else for (const item of namedBindings.elements) names.add(item.name.text)
  }
  return names
}

function raw_port_calls(source: ts.SourceFile): PortCounts {
  const imports = file_bindings(source)
  const counts: PortCounts = {}
  const pending: ts.Node[] = [source]
  while (pending.length > 0) {
    const node = pending.pop() as ts.Node
    if (
      ts.isTypeNode(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node)
    ) {
      continue
    }
    if (imports.size && ts.isCallExpression(node)) {
      let target = node.expression
      while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
        target = target.expression
      }
      if (ts.isIdentifier(target) && imports.has(target.text)) {
        counts.file_use = (counts.file_use ?? 0) + 1
      }
    }
    const kind = raw_port_kind(node)
    if (kind !== null) counts[kind] = (counts[kind] ?? 0) + 1
    node.forEachChild((child) => {
      pending.push(child)
    })
  }
  return counts
}

function port_findings_collect(
  names: readonly string[],
  read: (file: string) => ts.SourceFile,
  ports: Record<string, readonly RawPortKind[]>,
): Record<string, PortCounts> {
  const found: Record<string, PortCounts> = {}
  for (const file of names) {
    const counts = raw_port_calls(read(file))
    const allowed = new Set(ports[file] ?? [])
    const kept: PortCounts = {}
    for (const kind of ['clock', 'timer', 'file'] as const) {
      const count = counts[kind] ?? 0
      if (count > 0 && !allowed.has(kind)) kept[kind] = count
    }
    if (counts.file_use && !allowed.has('file')) kept.file_use = counts.file_use
    if (Object.keys(kept).length > 0) found[file] = kept
  }
  return found
}

test('raw port gate catches new calls, rejects stale exceptions, and allows ports', () => {
  const parse = (name: string, text: string) =>
    ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  const samples: Record<string, string> = {
    'shared/time.ts':
      'export const c = () => Date.now(); export const t = (f: () => void) => setTimeout(f, 1)',
    'server/storage.ts': 'import fs from "node:fs"; export const r = fs.readFileSync',
    'server/pure.ts': [
      '// Date.now() and setTimeout in comments are ignored',
      'export type T = ReturnType<typeof setTimeout>',
      'export const s = "Date.now() setTimeout node:fs"',
      'export const d = (ms: number) => new Date(ms).toISOString()',
      'export const u = () => new Date(Date.UTC(2026, 0, 1))',
      'export const m = (clock: { setTimeout(): void }) => clock.setTimeout()',
    ].join('\n'),
    'server/raw_clock.ts':
      'const a = Date.now(); const b = Date.now; const c = new Date(); const d = performance.now()',
    'server/raw_timer.ts':
      'const t = globalThis.setTimeout(() => {}, 1); clearTimeout(t); setInterval(() => {}, 1)',
    'server/raw_file.ts': 'import "node:fs/promises"; const f = Bun.file("x")',
  }
  const found = port_findings_collect(
    Object.keys(samples).sort(),
    (name) => parse(name, samples[name]!),
    port_files,
  )
  expect(found).toEqual({
    'server/raw_clock.ts': { clock: 4 },
    'server/raw_file.ts': { file: 2 },
    'server/raw_timer.ts': { timer: 3 },
  })
  const calls = parse('io.ts', [
    'import disk, { statSync as stat } from "node:fs"',
    'disk.promises.readFile("one"); disk.writeFileSync("two", ""); stat("three")',
  ].join('\n'))
  expect(raw_port_calls(calls)).toEqual({ file: 1, file_use: 3 })
  const waits = parse('timers.ts', 'AbortSignal.timeout(1); Bun.sleep(1)')
  expect(raw_port_calls(waits)).toEqual({ timer: 2 })
  // A port file may only use its own capability: raw file I/O in shared/time.ts is rejected.
  const leaked_port = port_findings_collect(
    ['shared/time.ts'],
    (name) => parse(name, 'import fs from "node:fs"; export const x = fs'),
    port_files,
  )
  expect(leaked_port).toEqual({ 'shared/time.ts': { file: 1 } })
  // Shrinking rule: a listed exception that no longer exists fails equality with found.
  expect(found).not.toEqual({ ...found, 'server/stale.ts': { clock: 1 } })
})

test('no raw clock, timer or file call appears outside the ports and shrinking exceptions', () => {
  const audited = files.filter(
    (file) => /^(server|shared|relay)\/.*\.tsx?$/.test(file) && !file.includes('.test.'),
  )
  const found = port_findings_collect(audited, source_parse, port_files)
  expect(found).toEqual(port_exceptions)
})
