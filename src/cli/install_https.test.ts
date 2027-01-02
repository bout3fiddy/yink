import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { https_setup, type HttpsSetup } from './install_https'
import { identity_read, identity_write, type Names } from '../server/own_name'

const claimed = { name: 'k3f9q2mz7x4c.yink.app', secret: 'c'.repeat(64) }
const handshake_url = `https://${'b'.repeat(26)}.yink.app`

function setup(over: Partial<HttpsSetup> = {}) {
  const lines: string[] = []
  let claims = 0
  const names: Names = {
    claim: async () => {
      claims += 1
      return claimed
    },
    handshake: async () => `${'b'.repeat(26)}.yink.app`,
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-install-https-'))
  const base: HttpsSetup = {
    directory,
    names,
    port: 50041,
    handshake: async () => handshake_url,
    wait: async () => {},
    say: (line) => void lines.push(line),
  }
  return { options: { ...base, ...over }, lines, directory, claims: () => claims }
}

test('install claims an identity once and waits for the handshake server', async () => {
  let checks = 0
  const run = setup({
    handshake: async () => (++checks < 3 ? null : handshake_url),
  })
  expect(await https_setup(run.options)).toBe('handshake')
  expect(identity_read(run.directory)).toEqual(claimed)
  expect(run.lines.at(-1)).toBe('  ✓ Works at home and away over HTTPS')
  expect(checks).toBe(3)

  expect(await https_setup(run.options)).toBe('handshake')
  expect(run.claims()).toBe(1)
})

test('a slow handshake or a stopped board is reported plainly', async () => {
  let asked = 0
  const slow = setup({ handshake: async () => (asked++, null) })
  expect(await https_setup(slow.options)).toBe('later')
  expect(asked).toBe(60)

  const stopped = setup({ port: null })
  expect(await https_setup(stopped.options)).toBe('not_running')
  expect(identity_read(stopped.directory)).toEqual(claimed)
})

test('an unreachable names service never fails the install', async () => {
  const run = setup()
  const offline: Names = {
    ...run.options.names,
    claim: async () => Promise.reject(new Error('offline')),
  }
  expect(await https_setup({ ...run.options, names: offline })).toBe('no_name')
  expect(run.lines.at(-1)).toContain('plain http')

  const kept = setup()
  identity_write(kept.directory, claimed)
  fs.chmodSync(path.join(kept.directory, 'https.name'), 0o644)
  expect(await https_setup(kept.options)).toBe('no_name')
})

test('an older identity that cannot be rewritten keeps install going', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-install-https-locked-'))
  try {
    fs.writeFileSync(
      path.join(directory, 'https.name'),
      `${JSON.stringify({ name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'a'.repeat(64) })}\n`,
      { mode: 0o600 },
    )
    fs.chmodSync(directory, 0o500)
    let outcome: unknown = 'threw'
    let failure: unknown = null
    try {
      outcome = await https_setup({
        directory,
        names: {
          claim: async () => {
            throw new Error('not asked')
          },
          handshake: async () => 'not asked',
        },
        port: null,
        handshake: async () => null,
        wait: async () => {},
        say: () => {},
      })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeNull()
    expect(outcome).toBe('no_name')
  } finally {
    fs.chmodSync(directory, 0o700)
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a stopped first install keeps its identity before the data folder exists', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-install-missing-'))
  const directory = path.join(root, 'data')
  let claims = 0
  const lines: string[] = []
  try {
    const outcome = await https_setup({
      directory,
      names: {
        claim: async () => {
          claims += 1
          return claimed
        },
        handshake: async () => `${'b'.repeat(26)}.yink.app`,
      },
      port: null,
      handshake: async () => null,
      wait: async () => {},
      say: (line) => void lines.push(line),
    })
    expect(outcome).toBe('not_running')
    expect(identity_read(directory)).toEqual(claimed)
    expect(claims).toBe(1)
    expect(lines.at(-1)).toContain('ready to connect once the board runs')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('two overlapping installs keep the identity the first one claimed', async () => {
  const second = { name: 'abcdefghijkm.yink.app', secret: 'b'.repeat(64) }
  const pending: Array<(identity: typeof claimed) => void> = []
  const names: Names = {
    claim: () => new Promise((resolve) => { pending.push(resolve) }),
    handshake: async () => handshake_url,
  }
  const options = (directory: string): HttpsSetup => ({
    directory, names, port: null, handshake: async () => null, wait: async () => {}, say: () => {},
  })
  const run = setup()
  try {
    const one = https_setup(options(run.directory))
    const two = https_setup(options(run.directory))
    pending[0]!(claimed)
    await one
    pending[1]!(second)
    await two
    expect(identity_read(run.directory)).toEqual(claimed)
  } finally {
    fs.rmSync(run.directory, { recursive: true, force: true })
  }
})

test('a linked data folder is refused without touching its target', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-install-linked-'))
  const outside = path.join(root, 'outside')
  const data = path.join(root, 'data')
  try {
    fs.mkdirSync(outside, { mode: 0o700 })
    fs.chmodSync(outside, 0o775)
    fs.symlinkSync(outside, data, 'dir')
    let claims = 0
    const outcome = await https_setup({
      directory: data,
      names: {
        claim: async () => {
          claims += 1
          return claimed
        },
        handshake: async () => handshake_url,
      },
      port: null,
      handshake: async () => null,
      wait: async () => {},
      say: () => {},
    })
    expect(outcome).toBe('no_name')
    expect(claims).toBe(0)
    expect(fs.statSync(outside).mode & 0o777).toBe(0o775)
    expect(fs.existsSync(path.join(outside, 'https.name'))).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an identity is kept where hard links are unavailable', async () => {
  const run = setup({ port: null })
  const real = fs.linkSync
  try {
    fs.linkSync = (() => {
      throw Object.assign(new Error('hard links are unavailable'), { code: 'EPERM' })
    }) as typeof fs.linkSync
    expect(await https_setup(run.options)).toBe('not_running')
  } finally {
    fs.linkSync = real
  }
  expect(identity_read(run.directory)).toEqual(claimed)
})

test('an install racing a winner keeps the identity where hard links are unavailable', async () => {
  const run = setup({ port: null })
  const real_link = fs.linkSync
  try {
    fs.linkSync = (() => {
      identity_write(run.directory, claimed)
      throw Object.assign(new Error('hard links are unavailable'), { code: 'EPERM' })
    }) as typeof fs.linkSync
    expect(await https_setup(run.options)).toBe('not_running')
    expect(identity_read(run.directory)).toEqual(claimed)
    expect(run.lines.some((line) => line.includes('plain http'))).toBe(false)
  } finally {
    fs.linkSync = real_link
    fs.rmSync(run.directory, { recursive: true, force: true })
  }
})

test('an identity is kept when hard links report ENOTSUP', async () => {
  const run = setup({ port: null })
  const real = fs.linkSync
  try {
    fs.linkSync = (() => {
      throw Object.assign(new Error('hard links are unsupported'), { code: 'ENOTSUP' })
    }) as typeof fs.linkSync
    expect(await https_setup(run.options)).toBe('not_running')
  } finally {
    fs.linkSync = real
  }
  try {
    expect(identity_read(run.directory)).toEqual(claimed)
  } finally {
    fs.rmSync(run.directory, { recursive: true, force: true })
  }
})
