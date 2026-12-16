// Read unquoted paths. A missing merge base, truncated output or an unfamiliar
// record is never an empty set of changes that might excuse a check.
import { command, push_filter } from './gate_github'
import { missing_main, type Result } from './gate_report'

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

// Local feedback includes unstaged, staged and new files. On GitHub compare
// only the exact checkout being tested against its pinned base.
export function branch_changes(base: string, local = false): Change[] | null {
  const args = ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', base]
  if (!local) args.push('HEAD')
  const raw = git_output([...args, '--'])
  if (raw === null) return null
  const changes = changes_parse(raw)
  if (!local || !changes) return changes
  const extra = git_output(['ls-files', '-z', '--others', '--exclude-standard'])
  if (extra === null) return null
  for (const path of extra.split('\0')) {
    if (path) changes.push({ path, edit: false })
  }
  return changes
}

export function main_base(): string | null {
  const base = git_output(['merge-base', '--all', 'refs/remotes/origin/main', 'HEAD'])?.trim()
  return base && /^[a-f0-9]{40}$/.test(base) ? base : null
}

type MainRun = {
  headSha: string; headBranch: string; event: string; status: string; conclusion: string
  jobs: Result[]
}

export function verified_main(sha: string, run: MainRun): boolean {
  return run?.headSha === sha && run.headBranch === 'main' && run.event === 'push' &&
    run.status === 'completed' && run.conclusion === 'success' && Array.isArray(run.jobs) &&
    run.jobs.every((job) => job.status === 'completed' &&
      (job.conclusion === 'skipped' || job.conclusion === 'success')) &&
    missing_main(run.jobs).length === 0
}

export function main_passed(sha: string): boolean {
  const result = command('gh', [
    'run', 'list', '--workflow', 'gate.yml', ...push_filter(sha, 'main'), '--limit', '1',
    '--json', 'databaseId', '--jq', '.[0].databaseId',
  ])
  const id = result.out.trim()
  if (!result.ok || !/^\d+$/.test(id)) return false
  const run = command('gh', [
    'run', 'view', id, '--json', 'headSha,headBranch,event,status,conclusion,jobs',
  ])
  if (!run.ok) return false
  try {
    return verified_main(sha, JSON.parse(run.out))
  } catch {
    return false
  }
}

// The tag workflow reads the result itself and passes no token to this process.
if (import.meta.main) {
  const sha = process.argv[2] ?? ''
  if (!/^[a-f0-9]{40}$/.test(sha) || !verified_main(sha, await Bun.stdin.json())) {
    console.error('The full main gate has not passed on this commit.')
    process.exit(1)
  }
}
