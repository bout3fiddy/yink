// How much of the gate a branch's push asks for, from the files it changed since main
// (.github/workflows/gate.yml). Unit tests and the typecheck always run. Beyond them:
//
//   unit   only words and the gate's own scripts changed: nothing more
//   site   only the landing page and the docs changed (and such words): the site's journey
//   full   anything else, or nothing known: simulation, the handshake server, every journey
//
// A path this does not know asks for everything, so a new part of the tree is tested whole
// until someone says here that it need not be. Main is always full: it is the net under this.

import { spawnSync } from 'node:child_process'

export type GateScope = 'unit' | 'site' | 'full'

const unit_only = [/\.md$/, /^docs\//, /^src\/dev\//]
const site_only = [
  /^site\//,
  /^src\/docs\//,
  /^src\/site\//,
  /^wrangler\.jsonc$/,
  /^tests\/site\.e2e\.ts$/,
]

export function gate_scope(paths: string[]): GateScope {
  if (paths.length === 0) return 'full'
  let scope: GateScope = 'unit'
  for (const path of paths) {
    if (unit_only.some((known) => known.test(path))) continue
    if (!site_only.some((known) => known.test(path))) return 'full'
    scope = 'site'
  }
  return scope
}

function git_lines(args: string[]): string[] | null {
  const done = spawnSync('git', args, { encoding: 'utf8' })
  if (done.status !== 0) return null
  return done.stdout.split('\n').filter((line) => line !== '')
}

// What the branch changed since it left main. When git cannot say, everything is asked for.
// A test-only branch still runs the journeys. Compare builds when the client or
// server can differ, including their common code, shipped assets and dependencies.
// Main, a requested full run and an unknown diff always compare both builds.
export function board_speed_needed(paths: string[]): boolean {
  if (paths.length === 0) return true
  return paths.some((path) => {
    if (/\.md$|\.(test|spec)\.[jt]sx?$/.test(path)) return false
    return /^(src\/(client|server|shared|relay|runtime|names)|public)\//.test(path) ||
      /^(package\.json|bun\.lock|vite\.config\.ts|index\.html)$/.test(path)
  })
}

function changed_paths(): string[] {
  if (process.env.GATE_FULL === 'true') return []
  const base = git_lines(['merge-base', 'origin/main', 'HEAD'])
  if (base === null || base.length !== 1) return []
  return git_lines(['diff', '--name-only', '--no-renames', `${base[0]}..HEAD`]) ?? []
}

if (import.meta.main) {
  const paths = changed_paths()
  console.log(`scope=${gate_scope(paths)}`)
  console.log(`board_speed=${board_speed_needed(paths)}`)
}
