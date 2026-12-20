// The two simulations use a core. The CLI, listeners and servers spend much of
// their time waiting on children and sockets. Give those files their own processes
// on the same runner (timings from 49698586747 and 49702140931). Tests within each
// stay serial as some replace the clock or environment. Local discovery is unchanged.
// A file that bounds a wait by the wall clock runs last, alone: beside the others it
// measured the runner's queue (macOS, 50275086643: COMMIT p99 0.8 ms, wait p99 23 ms).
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

export function unit_file(file: string) {
  return /[._](test|spec)\.[cm]?[jt]sx?$/i.test(file)
}

function lane(file: string) {
  if (file === 'src/server/canvas_push.test.ts') return 'timed'
  if (file === 'src/cli/cli.test.ts') return 'cli'
  if (file.startsWith('tests/')) return 'listeners'
  if (file === 'src/server/direct_simulation.test.ts' ||
    file === 'src/relay/relay_simulation.test.ts' ||
    file.startsWith('src/simulation/')) return 'transport'
  if (file.startsWith('src/server/') || file.startsWith('src/runtime/')) return 'server'
  if (file.startsWith('src/client/')) return 'client'
  return 'rest'
}

export function unit_groups(files: readonly string[], phase: 'all' | 'remaining' = 'all') {
  const groups: Record<ReturnType<typeof lane>, string[]> = {
    cli: [], listeners: [], transport: [], server: [], client: [], rest: [], timed: [],
  }
  const completed = new Set<string>(phase === 'remaining' ? quick_files : [])
  for (const file of files) {
    if (!unit_file(file)) continue
    if (completed.delete(file)) continue
    groups[lane(file)].push('./' + file)
  }
  if (completed.size) throw new Error('Missing quick tests ' + [...completed].join(', '))
  return Object.values(groups)
}

// Bun rejects .only in CI. Apply the same check to these local units without
// changing the parent environment (local browsers must still take the queue).
export function unit_command(files: string[]) {
  if (!files.length) throw new Error('Empty unit test group')
  return { cmd: [process.execPath, 'test', ...files], env: { ...process.env, CI: 'true' } }
}

async function run(files: string[]) {
  const child = Bun.spawn({
    ...unit_command(files),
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
  const timed = groups.pop() ?? []
  const results = await Promise.all(groups.map(run))
  if (timed.length) results.push(await run(timed))
  if (results.some((status) => status !== 0)) process.exit(1)
}
