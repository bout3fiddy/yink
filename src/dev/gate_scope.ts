// Every push runs all units, typechecking and the build. Only changes to known
// independent inputs can narrow a branch. Main and explicit runs always run in full.
import { branch_changes, main_base, main_passed, type Change } from './gate_changes'
import { needs_ffmpeg } from './gate_shards'

type Plan = { scope: 'unit' | 'focused' | 'web' | 'full'; journeys: string[]; reason: string }
const full = (reason: string): Plan => ({ scope: 'full', journeys: [], reason })

const words = /^(AGENTS|CLAUDE|README|DESIGN|TIGER_STYLE)\.md$|^(docs|tests|formal)\/[\w/-]+\.md$/
const site = /^(site|src\/(docs|site))\/[\w./-]+$|^wrangler\.jsonc$/
const unit = /^(src\/(client|server|shared|cli|runtime|simulation|names)\/|tests\/)\w+\.test\.tsx?$/
const journey = /^tests\/([a-z0-9_]+)\.e2e\.ts$/
const separate = new Set(['board_latency', 'drawer_timing', 'paired_open'])
const focused_max = 4

// Code under client/ can also run without a screen. Keep the simulator, handshake
// and worker inputs on the full path. The unit job checks this against their bundles.
const integration = new Set([
  'drawing_uploader', 'native_local_history', 'page_generation', 'native_timeline',
  'native_history_flow', 'native_history', 'sync_resume', 'sync_join', 'sync_inbox',
  'direct_line', 'board_pages', 'native_views', 'staged_socket',
])
const client = /^src\/client\/([a-z0-9_]+)\.(ts|tsx|css)$/

// The focused machines have the site's Chromium setup. Media, benchmarks,
// shared fixtures and any change to discovery need the regular machines.
export function candidate(changes: Change[] | null): Plan {
  if (!changes?.length) return full('no reliable diff')
  const files = new Set<string>()
  let web = false
  for (const { path, edit } of changes) {
    if (!edit) return full('added, removed or changed file type')
    if (words.test(path) || unit.test(path)) continue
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

if (import.meta.main) {
  const base = process.argv[2] ?? ''
  const eligible = process.env.GATE_FULL === 'false' && /^[a-f0-9]{40}$/.test(base)
  const plan = eligible ? branch_plan(base, candidate(branch_changes(base))) : full('full run')
  console.error('Gate:', plan.reason)
  console.log('scope=' + plan.scope)
  console.log('journeys=' + JSON.stringify(plan.journeys))
  console.log('reason=' + plan.reason)
}
