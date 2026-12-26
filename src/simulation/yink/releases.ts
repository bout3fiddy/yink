// Other releases of Yink, beside this source: the last ones people had, among them the oldest they
// can go back to, taken as they were from the repository's history, and those to come, which are
// this source under a higher number.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../../shared/assert'
import { Pack, pack_text } from './pack'
import { git, older, released_minors, root, version } from './version'

export type Release = {
  readonly version: string
  readonly command: Pack
  readonly picture_thread: Pack
  // The document of its page.
  readonly page: string
  // What it has a browser run between its pages and the network.
  readonly worker: string
}

// As Yink's own pages say (architecture-storage.html).
const kept_back = '1.13.0'
const place = path.join(fs.realpathSync(os.tmpdir()), `yink-simulation-${process.getuid?.() ?? 0}`)
// Some people do not update for long: so many minor releases back.
const minors_count = 6
const files = ['command.js', 'picture_thread.js', 'index.html', 'sw.js'] as const

// Which of them, when these are the last of each minor release.
export const releases_wanted = (minors: readonly string[]): string[] =>
  [...new Set([kept_back, ...minors.slice(0, minors_count)])]

// None without the repository's history.
const releases_old = releases_wanted(released_minors)
  .filter((one) => one !== version && git('rev-parse', '--verify', `v${one}^{commit}`) !== null)
  .sort((one, other) => older(one, other) ? -1 : 1)

// Packed once, and kept beside the system's other temporary files.
async function release_packed(old: string): Promise<string> {
  const own = ['pack.ts', 'releases.ts'].map((name) =>
    fs.readFileSync(path.join(import.meta.dir, name), 'utf8'))
  const packer = Bun.hash(own.join('')).toString(36)
  const folder = path.join(place, `${old}-${git('rev-parse', `v${old}^{commit}`)}-${packer}`)
  if (fs.existsSync(folder)) return folder
  fs.mkdirSync(place, { recursive: true, mode: 0o700 })
  const work = fs.mkdtempSync(path.join(place, 'work-'))
  try {
    const source = path.join(work, 'source')
    const done = path.join(work, 'done')
    fs.mkdirSync(source)
    fs.mkdirSync(done)
    const names = ['src', 'public', 'package.json', 'tsconfig.json', 'index.html']
    const archive = execFileSync('git', ['archive', `v${old}`, ...names], {
      cwd: root, maxBuffer: 2 ** 30,
    })
    execFileSync('tar', ['-x', '-C', source], { input: archive })
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(source, 'node_modules'))
    for (const name of ['command', 'picture_thread'] as const) {
      const text = await pack_text(name, undefined, null, { root: source, version: old })
      fs.writeFileSync(path.join(done, `${name}.js`), text)
    }
    fs.copyFileSync(path.join(source, 'index.html'), path.join(done, 'index.html'))
    fs.copyFileSync(path.join(source, 'public/sw.js'), path.join(done, 'sw.js'))
    // Another process may have been faster.
    try {
      fs.renameSync(done, folder)
    } catch (error) {
      if (!fs.existsSync(folder)) throw error
    }
    return folder
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

function release_old(old: string, folder: string): Release {
  const [command, picture_thread, page, worker] = files.map((name) =>
    fs.readFileSync(path.join(folder, name), 'utf8')) as [string, string, string, string]
  return {
    version: old, page, worker, command: new Pack(`command-${old}`, command),
    picture_thread: new Pack(`picture-thread-${old}`, picture_thread),
  }
}

// This source as a later release. Its lines are the same, and it is told apart by its number only.
function release_next(now: Release, next: string): Release {
  const own = `version: "${now.version}"`
  assert(now.command.text.includes(own), 'a release says its number')
  const text = now.command.text.replaceAll(own, `version: "${next}"`)
  return { ...now, version: next, command: new Pack(now.command.name, text) }
}

// Every release a run may ask for, each made when it is first run.
export class Releases {
  private readonly made = new Map<string, Release>()
  private readonly folders = new Map<string, string>()

  constructor(readonly now: Release) {
    this.made.set(now.version, now)
  }

  async old_find(): Promise<void> {
    for (const old of releases_old) this.folders.set(old, await release_packed(old))
  }

  // Older ones there are here, oldest first.
  get old(): string[] {
    return [...this.folders.keys()]
  }

  get(asked: string): Release {
    let release = this.made.get(asked)
    if (release !== undefined) return release
    const folder = this.folders.get(asked)
    if (folder !== undefined) release = release_old(asked, folder)
    else {
      assert(older(this.now.version, asked), 'a release is an older one or one to come')
      release = release_next(this.now, asked)
    }
    this.made.set(asked, release)
    return release
  }
}
