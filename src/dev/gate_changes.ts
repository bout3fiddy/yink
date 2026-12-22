// Read unquoted paths. A missing merge base, truncated output or an unfamiliar
// record is never an empty set of changes that might excuse a check.
import { command, push_filter } from './gate_github'
import {
  gate_report, main_mac_branch_run, missing_mac, missing_main, type GateRun, type Result,
} from './gate_report'

export type Change = { path: string; edit: boolean }

export function changes_parse(raw: string): Change[] | null {
  const fields = raw.split('\0')
  if (fields.pop() !== '' || fields.length % 2 !== 0) return null
  const changes: Change[] = []
  for (let i = 0; i < fields.length; i += 2) {
    const header = fields[i]!
    const path = fields[i + 1]!
    const match = /^:(\d{6}) (\d{6}) [a-f0-9]{40} [a-f0-9]{40} ([ADMT])$/.exec(header)
    if (!match || !path || path.includes('\ufffd')) return null
    const edit = match[1] === '100644' && match[2] === '100644' && match[3] === 'M'
    changes.push({ path, edit })
  }
  return changes
}

function git_output(args: string[]) {
  const result = command('git', args)
  return result.ok ? result.out : null
}

// A local plan supplies the new files from its one index read (possibly none).
// Without it compare only the exact commit being tested against its pinned base.
export function branch_changes(base: string, untracked?: string[]): Change[] | null {
  const args = ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', base]
  if (untracked === undefined) args.push('HEAD')
  const raw = git_output([...args, '--'])
  if (raw === null) return null
  const changes = changes_parse(raw)
  if (changes && untracked) for (const path of untracked) changes.push({ path, edit: false })
  return changes
}

export function main_base(): string | null {
  const base = git_output(['merge-base', '--all', 'refs/remotes/origin/main', 'HEAD'])?.trim()
  return base && /^[a-f0-9]{40}$/.test(base) ? base : null
}

export function is_ancestor(base: string, head: string): boolean {
  return command('git', ['merge-base', '--is-ancestor', base, head]).ok
}

type MainRun = {
  headSha: string; headBranch: string; event: string; status: string; conclusion: string | null
  jobs: Result[]
}

export type VerifiedRun = GateRun & { event: string }

function run_clean(run: MainRun): boolean {
  return run.status === 'completed' && run.conclusion === 'success' && Array.isArray(run.jobs) &&
    run.jobs.every((job) => job.status === 'completed' &&
      (job.conclusion === 'skipped' || job.conclusion === 'success'))
}

export function verified_main(sha: string, run: MainRun): boolean {
  return run?.headSha === sha && run.headBranch === 'main' && run.event === 'push' &&
    run_clean(run) && missing_main(run.jobs).length === 0
}

export function verified_main_mac_only(sha: string, run: MainRun): string | null {
  if (run?.headSha !== sha || run.headBranch !== 'main' || run.event !== 'push') return null
  if (!run_clean(run) || missing_mac(run.jobs).length !== 0) return null
  return main_mac_branch_run(run.jobs)
}

export function verified_branch_linux(sha: string, run: VerifiedRun): boolean {
  if (run?.headSha !== sha || run.headBranch === 'main' || run.event !== 'push') return false
  if (!run_clean(run)) return false
  return gate_report(run).exit_code === 0
}

const run_fields = 'databaseId,url,headSha,headBranch,event,status,conclusion,jobs'

function run_view_json(id: string): VerifiedRun | null {
  const run = command('gh', ['run', 'view', id, '--json', run_fields])
  if (!run.ok) return null
  try {
    return JSON.parse(run.out) as VerifiedRun
  } catch {
    return null
  }
}

export function branch_linux_run(sha: string): VerifiedRun | null {
  const list = command('gh', [
    'run', 'list', '--workflow', 'gate.yml', '--commit', sha, '--event', 'push', '--limit', '10',
    '--json', 'databaseId,headBranch,status,conclusion',
  ])
  if (!list.ok) return null
  let runs: { databaseId: number; headBranch: string; status: string; conclusion: string }[]
  try {
    runs = JSON.parse(list.out)
  } catch {
    return null
  }
  let checked = 0
  for (const item of runs) {
    if (item.headBranch === 'main' || item.status !== 'completed') continue
    if (item.conclusion !== 'success' || !Number.isSafeInteger(item.databaseId)) continue
    const run = run_view_json(String(item.databaseId))
    if (run && verified_branch_linux(sha, run)) return run
    checked += 1
    if (checked >= 3) break
  }
  return null
}

export function main_passed(sha: string): boolean {
  const result = command('gh', [
    'run', 'list', '--workflow', 'gate.yml', ...push_filter(sha, 'main'), '--limit', '1',
    '--json', 'databaseId', '--jq', '.[0].databaseId',
  ])
  const id = result.out.trim()
  if (!result.ok || !/^\d+$/.test(id)) return false
  const run = run_view_json(id)
  if (!run) return false
  if (verified_main(sha, run)) return true
  const branch_id = verified_main_mac_only(sha, run)
  if (!branch_id) return false
  const branch = run_view_json(branch_id)
  return branch !== null && verified_branch_linux(sha, branch)
}

// The tag workflow reads the result itself and passes no token to this process.
if (import.meta.main) {
  const sha = process.argv[2] ?? ''
  if (!/^[a-f0-9]{40}$/.test(sha) || !verified_main(sha, await Bun.stdin.json())) {
    console.error('The full main gate has not passed on this commit.')
    process.exit(1)
  }
}
