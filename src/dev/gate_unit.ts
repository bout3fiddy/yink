// The gate's slowest unit files do different kinds of work. Run CLI processes alongside
// the CPU-bound simulations on the same runner. Tests within each process stay serial:
// some replace the clock or environment. Local bun test keeps its normal discovery.
import { git } from './gate_github'

export function unit_groups(files: readonly string[]) {
  const commands: string[] = []
  const rest: string[] = []
  for (const file of files) {
    if (!/[._](test|spec)\.[cm]?[jt]sx?$/.test(file)) continue
    const group = file.startsWith('tests/') || file.startsWith('src/cli/') ? commands : rest
    group.push('./' + file)
  }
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
  const groups = unit_groups(git(['ls-files', '-z']).split('\0'))
  const results = await Promise.all(groups.map(run))
  if (results.some((status) => status !== 0)) process.exit(1)
}
