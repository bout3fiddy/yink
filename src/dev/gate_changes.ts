// Read unquoted paths. A missing merge base, truncated output or an unfamiliar
// record is never an empty set of changes that might excuse a check.
import { command, push_filter } from './gate_github'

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
}

export function verified_main(sha: string, runs: MainRun[]): boolean {
  const run = runs[0]
  return runs.length === 1 && run?.headSha === sha && run.headBranch === 'main' &&
    run.event === 'push' && run.status === 'completed' && run.conclusion === 'success'
}

export function main_passed(sha: string): boolean {
  const result = command('gh', [
    'run', 'list', '--workflow', 'gate.yml', ...push_filter(sha, 'main'), '--limit', '1',
    '--json', 'headSha,headBranch,event,status,conclusion',
  ])
  if (!result.ok) return false
  try {
    return verified_main(sha, JSON.parse(result.out))
  } catch {
    return false
  }
}
