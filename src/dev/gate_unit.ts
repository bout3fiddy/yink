// The gate's slowest unit files do different kinds of work. Run CLI processes alongside
// the CPU-bound simulations on the same runner. Tests within each process stay serial:
// some replace the clock or environment. Local bun test keeps its normal discovery.
import { git } from './gate_github'
import { existsSync } from 'node:fs'

// The same small checks run locally before a build and at the front of each unit job.
// Everything outside this list still runs in the regular gate, including new files.
export const quick_files = [
  'tests/transitions.test.ts',
  'tests/services.test.ts',
  'tests/guards.test.ts',
  'tests/guard_page.test.ts',
  'src/cli/agent_host_core.test.ts',
  'src/client/contacts.test.ts',
  'src/client/gesture.test.ts',
  'src/client/chat_delivery.test.ts',
  'src/client/held_fetch.test.ts',
  'src/client/picture_reads.test.ts',
  'src/client/poll_fetch.test.ts',
  'src/client/reconnect_watch.test.ts',
  'src/server/approval_journal.test.ts',
] as const

export function unit_groups(files: readonly string[], phase: 'all' | 'remaining' = 'all') {
  const commands: string[] = []
  const rest: string[] = []
  const completed = new Set<string>(phase === 'remaining' ? quick_files : [])
  for (const file of files) {
    if (!/[._](test|spec)\.[cm]?[jt]sx?$/.test(file)) continue
    if (completed.delete(file)) continue
    const group = file.startsWith('tests/') || file.startsWith('src/cli/') ? commands : rest
    group.push('./' + file)
  }
  if (completed.size) throw new Error('Missing quick tests ' + [...completed].join(', '))
  return [commands, rest]
}

async function run(files: string[]) {
  if (!files.length) throw new Error('Empty unit test group')
  const child = Bun.spawn(['bun', 'test', ...files], {
    stdout: 'inherit',
    stderr: 'inherit',
  })
  return child.exited
}

if (import.meta.main) {
  const phase = process.argv[2] ?? 'all'
  if (phase === 'quick') {
    for (const file of quick_files) {
      if (!existsSync(file)) throw new Error('Missing quick test ' + file)
    }
    process.exit(await run(quick_files.map((file) => './' + file)))
  }
  if (phase !== 'all' && phase !== 'remaining') throw new Error('Unknown phase ' + phase)
  const groups = unit_groups(git(['ls-files', '-z']).split('\0'), phase)
  const results = await Promise.all(groups.map(run))
  if (results.some((status) => status !== 0)) process.exit(1)
}
