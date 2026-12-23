// Every push runs all units, typechecking and the build. Only changes to known
// independent inputs can narrow a branch. Main reuses verified branch Linux runs
// for the exact commit and base, and otherwise runs everything.
import {
  branch_changes, branch_linux_run, is_ancestor, main_base, main_passed, type Change,
  type VerifiedRun,
} from './gate_changes'
import { branch_plan_name, scope_base } from './gate_report'
import { needs_ffmpeg } from './gate_shards'
import { sim_unit_files, unit_file } from './gate_unit'

type Plan = { scope: 'unit' | 'focused' | 'web' | 'full'; journeys: string[]; reason: string }
export type MainPlan =
  | { scope: 'mac-only'; branch_run: string; reason: string }
  | { scope: 'full'; branch_run: ''; reason: string }

const full = (reason: string): Plan => ({ scope: 'full', journeys: [], reason })
const main_full = (reason: string): MainPlan => ({ scope: 'full', branch_run: '', reason })
const sha40 = /^[a-f0-9]{40}$/

const words = /^(AGENTS|CLAUDE|README|DESIGN|TIGER_STYLE)\.md$|^(docs|tests|formal)\/[\w/-]+\.md$/
const site = /^(site|src\/(docs|site))\/[\w./-]+$|^wrangler\.jsonc$/
const unit = /^(src\/(client|server|shared|cli|runtime|simulation|names)\/|tests\/)\w+\.test\.tsx?$/
const sim_unit = new Set<string>(sim_unit_files)
const journey = /^tests\/([a-z0-9_]+)\.e2e\.ts$/
const separate = new Set(['board_latency', 'drawer_timing', 'paired_open'])
const focused_max = 4

// Code under client/ can also run without a screen. Keep the simulator, handshake
// and worker inputs on the full path. The unit job checks this against their bundles.
const integration = new Set([
  'drawing_uploader', 'native_local_history', 'page_generation', 'page_hold', 'native_timeline',
  'native_history_flow', 'native_history', 'sync_resume', 'sync_join', 'sync_inbox',
  'direct_line', 'board_pages', 'native_views', 'staged_socket',
])
const sim_cli = new Set(['src/cli/board_process.ts', 'src/cli/proposal_reader.ts'])
const client = /^src\/client\/([a-z0-9_]+)\.(ts|tsx|css)$/

export function sim_affected(paths: readonly string[]): boolean {
  for (const path of paths) {
    if (path === 'package.json' || path === 'bun.lock' || sim_cli.has(path)) return true
    if (/^src\/simulation\/[\w./-]+\.ts$/.test(path)) return true
    if (/^src\/(server|shared|runtime)\/[\w./-]+\.ts$/.test(path) && !unit_file(path)) return true
    const module = client.exec(path)?.[1]
    if (module && integration.has(module)) return true
  }
  return false
}

// The focused machines have the site's Chromium setup. Media, benchmarks,
// shared fixtures and any change to discovery need the regular machines.
export function candidate(changes: Change[] | null): Plan {
  if (!changes?.length) return full('no reliable diff')
  const files = new Set<string>()
  let web = false
  for (const { path, edit } of changes) {
    if (!edit) return full('added, removed or changed file type')
    if (words.test(path) || (unit.test(path) && !sim_unit.has(path))) continue
    const module = client.exec(path)?.[1]
    if (module && !integration.has(module)) {
      web = true
      continue
    }
    if (site.test(path)) {
      files.add('site')
      continue
    }
    const name = journey.exec(path)?.[1]
    if (!name || separate.has(name) || needs_ffmpeg(name)) return full('shared or unknown input')
    files.add(name)
  }
  if (web) return { scope: 'web', journeys: [], reason: 'run every browser and speed check' }
  if (files.size > focused_max) return full('many journeys changed')
  const journeys = [...files].sort()
  return journeys.length
    ? { scope: 'focused', journeys, reason: 'only independent journeys, site or unit inputs' }
    : { scope: 'unit', journeys, reason: 'only words or unit tests' }
}

// Keep a stale branch or missing run history from certifying partial work.
// A deployment or manual rerun with the same SHA does not count as a push.
export function branch_plan(
  base: string, proposal: Plan, fork = main_base, passed = main_passed,
): Plan {
  if (proposal.scope === 'full') return proposal
  if (base !== fork() || !passed(base)) return full('no passing main push at the branch base')
  return proposal
}

// Fast-forwarding a passing branch onto main skips redundant Linux jobs when
// the branch already passed against the exact previous main commit.
export function main_plan(
  sha: string,
  before: string,
  ancestor = is_ancestor,
  find_branch: (commit: string) => VerifiedRun | null = branch_linux_run,
  base_passed = main_passed,
): MainPlan {
  if (!sha40.test(sha) || !sha40.test(before) || sha === before || !ancestor(before, sha)) {
    return main_full('no verified fast-forward base')
  }
  const branch = find_branch(sha)
  if (!branch) return main_full('no verified Linux branch run for commit')
  if (scope_base(branch.jobs) !== before) return main_full('branch run used a different main base')
  const kind = branch_plan_name(branch.jobs)
  if (!kind) return main_full('branch run plan is unreadable')
  if (kind !== 'full' && !base_passed(before)) {
    return main_full('previous main commit is not verified')
  }
  return {
    scope: 'mac-only',
    branch_run: String(branch.databaseId),
    reason: 'Linux jobs passed in branch run ' + branch.databaseId,
  }
}

if (import.meta.main) {
  if (process.argv[2] === '--main') {
    const sha = process.argv[3] ?? ''
    const before = process.argv[4] ?? ''
    const plan = process.env.GATE_FULL === 'false'
      ? main_plan(sha, before) : main_full('full run')
    console.error('Gate:', plan.reason)
    console.log('scope=' + plan.scope)
    console.log('journeys=[]')
    console.log('branch_run=' + plan.branch_run)
    console.log('reason=' + plan.reason)
  } else {
    const base = process.argv[2] ?? ''
    const eligible = process.env.GATE_FULL === 'false' && sha40.test(base)
    const plan = eligible ? branch_plan(base, candidate(branch_changes(base))) : full('full run')
    console.error('Gate:', plan.reason)
    console.log('scope=' + plan.scope)
    console.log('journeys=' + JSON.stringify(plan.journeys))
    console.log('reason=' + plan.reason)
  }
}
