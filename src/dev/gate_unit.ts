import { git } from './gate_github'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'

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

export const sim_unit_files = [
  'src/simulation/simulation.test.ts',
] as const

const sim_unit_set = new Set<string>(sim_unit_files)

export function unit_file(file: string) {
  return /[._](test|spec)\.[cm]?[jt]sx?$/i.test(file)
}

export function mac_unit_file(file: string) {
  if (file === 'src/tiger_style.test.ts') return false
  if (file === 'src/simulation/outside/files.test.ts') return true
  return !/^(src\/(client|shared|docs|site|names|dev|simulation)\/)/.test(file)
}

type Lane =
  | 'cli' | 'listeners' | 'transport' | 'cli_board' | 'board_wake' | 'cli_other'
  | 'server_a' | 'server_b' | 'client_a' | 'client_b' | 'rest_a' | 'rest_b' | 'timed'

function half(file: string): 'a' | 'b' {
  let sum = 0
  for (const letter of file) sum += letter.charCodeAt(0)
  return sum % 2 === 0 ? 'a' : 'b'
}

function lane(file: string): Lane {
  if (file === 'src/server/canvas_push.test.ts') return 'timed'
  if (file === 'src/cli/cli.test.ts') return 'cli'
  if (file === 'src/cli/cli_board.test.ts') return 'cli_board'
  if (file === 'tests/board_wake.test.ts') return 'board_wake'
  if (file.startsWith('tests/')) return 'listeners'
  if (file === 'src/server/direct_simulation.test.ts' ||
    file === 'src/relay/relay_simulation.test.ts') return 'transport'
  if (file.startsWith('src/cli/')) return 'cli_other'
  if (file.startsWith('src/server/') || file.startsWith('src/runtime/')) {
    return `server_${half(file)}`
  }
  if (file.startsWith('src/client/')) {
    return `client_${half(file)}`
  }
  return `rest_${half(file)}`
}

export function unit_groups(files: readonly string[], phase: 'all' | 'remaining' | 'mac' = 'all') {
  const groups: Record<Lane, string[]> = {
    cli: [], listeners: [], transport: [], cli_board: [], board_wake: [], cli_other: [],
    server_a: [], server_b: [], client_a: [], client_b: [], rest_a: [], rest_b: [], timed: [],
  }
  const completed = new Set<string>(phase === 'all' ? [] : quick_files)
  for (const file of files) {
    if (!unit_file(file)) continue
    if (completed.delete(file)) continue
    if (phase !== 'all' && sim_unit_set.has(file)) continue
    if (phase === 'mac' && !mac_unit_file(file)) continue
    groups[lane(file)].push('./' + file)
  }
  if (completed.size) throw new Error('Missing quick tests ' + [...completed].join(', '))
  return Object.values(groups)
}

export function unit_command(files: string[], lane = 0) {
  if (!files.length) throw new Error('Empty unit test group')
  const env = { ...process.env, CI: 'true', TEST_PARALLEL_INDEX: String(lane) }
  return { cmd: [process.execPath, 'test', '--timeout', '20000', ...files], env }
}

export async function run_pool<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<number>,
): Promise<number[]> {
  const workers = Math.max(1, Math.min(limit, items.length))
  const results: number[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: workers }, worker))
  return results
}

async function run(files: string[], lane = 0) {
  const child = Bun.spawn({
    ...unit_command(files, lane),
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
  if (phase !== 'all' && phase !== 'remaining' && phase !== 'mac') {
    throw new Error('Unknown phase ' + phase)
  }
  const groups = unit_groups(git(['ls-files', '-z']).split('\0'), phase)
  const timed = groups.pop() ?? []
  const order = [3, 5, 7, 0, 6, 9, 1, 4, 2, 8, 10, 11]
  const queue = order.map((i) => groups[i] ?? []).filter((files) => files.length > 0)
  const cpus = availableParallelism()
  const limit = process.platform === 'darwin' ? Math.min(3, cpus) : Math.min(5, cpus + 1)
  const workers = Math.max(1, limit)
  const results = await run_pool(queue, workers, (files) => run(files, queue.indexOf(files)))
  if (timed.length) results.push(await run(timed))
  if (results.some((status) => status !== 0)) process.exit(1)
}
