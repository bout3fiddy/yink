import { command, failed_logs_print, git, run_await, run_find, stop } from './gate_github'
import { check_changes } from './gate_feedback'
import { gate_report, type GateRun } from './gate_report'

function branch_to_push(): string {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === 'HEAD') stop('No branch is checked out here. Make one, then run the gate.')
  if (branch === 'main') {
    stop('This is main. Work on a branch and gate that; `bun run gate main` says how main stands.')
  }
  const changed = git(['status', '--porcelain', '--untracked-files=no'])
  if (changed !== '') stop(`Commit first: the gate tests what is pushed. Not yet:\n${changed}`)
  return branch
}

async function main(): Promise<void> {
  const branch_asked = process.argv[2]
  let run: GateRun | null
  if (branch_asked === undefined) {
    const branch = branch_to_push()
    const sha = git(['rev-parse', 'HEAD'])
    await check_changes('push')
    if (branch_to_push() !== branch || git(['rev-parse', 'HEAD']) !== sha) {
      stop('Branch or commit changed during local checks. Run the gate again.')
    }
    const target = `${sha}:refs/heads/${branch}`
    const pushed = command('git', ['push', '--force-with-lease', 'origin', target])
    if (!pushed.ok) stop(`The push of ${branch} was refused:\n${pushed.out}`)
    run = await run_await(sha, branch)
  } else {
    run = run_find(['--branch', branch_asked, '--event', 'push'])
    if (run === null) stop(`No gate run for ${branch_asked} yet.`)
  }
  const report = gate_report(run)
  console.log(report.text)
  if (branch_asked !== undefined && report.exit_code !== 0) failed_logs_print(run)
  process.exit(report.exit_code)
}

await main()
