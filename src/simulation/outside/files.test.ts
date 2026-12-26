// The simulated disk answers as the real one does: the same random calls are made on both, and
// every answer, every error that is asked for and all that is left on the disk must be the same.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pick, prng_named } from './chance'
import { Clock } from './clock'
import { Files } from './files'
import { FilesApi, type Caller } from './files_api'
import type { Prng } from '../prng'

const rounds = 60
const calls = 120
type Api = typeof fs

function simulated(): Api {
  const clock = new Clock(Date.UTC(2026, 0, 1))
  const files = new Files(() => clock.date_ms())
  const caller: Caller = {
    uid: 501, gone: false, umask: 0o022, cwd: '/', check: () => {}, changing: () => {},
    changed: () => {}, output: () => {},
  }
  files.make_folder('/top/w')
  const owner = { gone: false, enter: (run: () => void) => run() }
  return new FilesApi(files, caller, clock, () => 'abcdef', () => 0, owner).api as unknown as Api
}

// The simulated disk is that of macOS 27. What comes of a name that ends with a slash, and of the
// folder above, is not the same on every other.
const newest = Number(os.release().split('.')[0]) >= 27
const names = ['a', 'b', 'c', 'd/a', 'd/b', 'd', 'd/e', 'd/e/f', 'l', 'a/x', 'none/a',
  ...newest ? ['d/', '..'] : []]
const flags = ['r', 'r+', 'w', 'wx', 'a', 'ax', 'w+']

// What comes before the folder both work in, which is not the same on the two disks.
const within = (file: string, at: (name: string) => string) =>
  file.replace(at('').slice(0, -'/w/'.length), '').replace(/(.)\/$/, '$1') || '/'

// One call, by name, with what it is given. `fds` are the files held open on that disk.
type Call = (api: Api, at: (name: string) => string, fds: number[]) => unknown

function call_random(prng: Prng): { call: Call; loose: boolean } {
  const one = pick(prng, names)
  const two = pick(prng, names)
  const text = 'x'.repeat(prng.below(20)) + prng.below(100)
  const flag = pick(prng, flags)
  const slot = prng.below(4)
  const size = prng.below(30)
  const recursive = prng.chance(0.5)
  const force = prng.chance(0.5)
  const place = prng.chance(0.5) ? prng.below(20) : null
  const list: Call[] = [
    (api, at) => api.writeFileSync(at(one), text, { flag }),
    (api, at) => api.readFileSync(at(one), 'utf8'),
    (api, at) => api.appendFileSync(at(one), text),
    (api, at) => within(api.mkdirSync(at(one), { recursive }) ?? '', at),
    (api, at) => api.readdirSync(at(one)).sort(),
    (api, at) => api.readdirSync(at(one), { withFileTypes: true })
      .map((entry) => [entry.name, entry.isDirectory(), entry.isSymbolicLink()]).sort(),
    (api, at) => api.unlinkSync(at(one)),
    (api, at) => api.rmdirSync(at(one)),
    (api, at) => one !== '..' && api.rmSync(at(one), { recursive, force }),
    (api, at) => api.renameSync(at(one), at(two)),
    (api, at) => api.linkSync(at(one), at(two)),
    (api, at) => api.symlinkSync(two, at(one)),
    (api, at) => api.existsSync(at(one)),
    (api, at) => api.copyFileSync(at(one), at(two)),
    (api, at) => within(api.realpathSync(at(one.replace(/\/$/, ''))), at),
    (api, at) => api.readlinkSync(at(one)),
    (api, at) => {
      const info = api.lstatSync(at(one))
      return [info.isFile(), info.isDirectory(), info.isSymbolicLink(), info.mode & 0o777,
        info.isFile() && info.size, info.isFile() && info.nlink]
    },
    (api, at) => api.statSync(at(one), { throwIfNoEntry: false })?.isFile(),
    (api, at) => api.truncateSync(at(one), size),
    (api, at, fds) => {
      if (fds.length >= 4) return
      fds.push(api.openSync(at(one), flag))
    },
    (api, _at, fds) => fds[slot] !== undefined && api.closeSync(fds.splice(slot, 1)[0]!),
    (api, _at, fds) => fds[slot] !== undefined && api.writeSync(fds[slot], text, place),
    (api, _at, fds) => {
      if (fds[slot] === undefined) return
      const into = Buffer.alloc(size + 1)
      const count = api.readSync(fds[slot], into, 0, size + 1, place)
      return into.subarray(0, count).toString()
    },
    (api, _at, fds) => fds[slot] !== undefined && api.readFileSync(fds[slot], 'utf8'),
    (api, _at, fds) => fds[slot] !== undefined && api.fstatSync(fds[slot]).size,
    (api, _at, fds) => fds[slot] !== undefined && api.ftruncateSync(fds[slot], size),
  ]
  const call = pick(prng, list)
  // Of two things wrong with a call, these name one or the other, and about the folder above each
  // macOS names another one.
  const loose = /linkSync|mkdirSync|renameSync/.test(call.toString()) || [one, two].includes('..')
  return { call, loose }
}

// What Yink asks for by name. How the others are called is not the same on every macOS.
const asked_for = ['ENOENT', 'EEXIST', 'ENOTEMPTY']

function answer(run: () => unknown): unknown {
  try {
    return run() ?? null
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === undefined) throw error
    return asked_for.includes(code) ? `error ${code}` : 'error'
  }
}

function everything(api: Api, folder: string, at = ''): unknown[] {
  return api.readdirSync(folder + at).sort().map((name) => {
    const file = `${folder}${at}/${name}`
    const info = api.lstatSync(file)
    if (info.isDirectory()) return [name, everything(api, folder, `${at}/${name}`)]
    return [name, info.isSymbolicLink() ? api.readlinkSync(file) : api.readFileSync(file, 'utf8')]
  })
}

// The simulated disk is a Mac's. Linux gives some errors another name.
test.skipIf(process.platform !== 'darwin')('the simulated disk answers as the real one', () => {
  for (let round = 0; round < rounds; round += 1) {
    const prng = prng_named(round, 'disk')
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-disk-')))
    fs.chmodSync(folder, 0o755)
    try {
      fs.mkdirSync(`${folder}/w`)
      const own = simulated()
      const fds: { real: number[]; own: number[] } = { real: [], own: [] }
      const told: string[] = []
      for (let count = 0; count < calls; count += 1) {
        const { call, loose } = call_random(prng)
        const real = answer(() => call(fs, (name) => `${folder}/w/${name}`, fds.real))
        const same = answer(() => call(own, (name) => `/top/w/${name}`, fds.own))
        told.push(`${call.toString().replace(/\s+/g, ' ')} -> ${JSON.stringify(real)}`)
        const wrong = [real, same].every((one) => String(one).startsWith('error'))
        if (!(loose && wrong) && !Bun.deepEquals(same, real)) {
          const last = told.slice(-3).join('\n')
          throw new Error(`Round ${round}, call ${count}: ${JSON.stringify(same)}, not as\n${last}`)
        }
        // Numbers of open files differ, but which are open does not.
        expect(fds.own.length).toBe(fds.real.length)
      }
      expect(everything(own, '/top/w')).toEqual(everything(fs, `${folder}/w`))
      for (const fd of fds.real) fs.closeSync(fd)
    } finally {
      fs.rmSync(folder, { recursive: true, force: true })
    }
  }
})
