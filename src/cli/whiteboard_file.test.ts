import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { binding_install, binding_read } from './whiteboard_file'

const session = 'aaaaaaaaaaaaaaaa'
const owner = 'keeper'
const token = 'a'.repeat(64)

function failure_of(read: () => void): string {
  try {
    read()
  } catch (error) {
    return error instanceof Error ? error.message : ''
  }

  return ''
}

test('a binding file without binding fields fails on its contents, not its path', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'binding-shape-')))

  try {
    const cases = [
      '{}',
      JSON.stringify({ session, owner, token: token.slice(0, 8) }),
      JSON.stringify({ session: 'default', owner, token }),
      JSON.stringify({ session, owner, token, generation: 'not a generation' }),
    ]

    for (const [index, contents] of cases.entries()) {
      const file = path.join(root, `${index}.binding`)
      fs.writeFileSync(file, contents, { mode: 0o600 })
      const message = failure_of(() => binding_read(file))
      expect(message).toMatch(/does not hold a valid binding/u)
      expect(message).not.toMatch(/safe absolute path|regular binding/iu)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a binding file under a folder anyone can write still fails on its path', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'binding-path-')))

  try {
    const file = path.join(root, 'board.binding')
    binding_install(file, { session, owner, token })
    expect(binding_read(file)).toEqual({ session, owner, token })
    fs.chmodSync(root, 0o777)

    expect(failure_of(() => binding_read(file))).toMatch(/safe absolute path/iu)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pruning sweeps abandoned binding working copies along with stale bindings', async () => {
  const { bindings_prune } = await import('./whiteboard_file')
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bindings-prune-')))

  try {
    const live = 'c'.repeat(64)
    const stale = 'd'.repeat(64)
    const install = '123e4567-e89b-42d3-a456-426614174000'
    const temp = path.join(folder, `.${install}.partial`)
    fs.writeFileSync(temp, JSON.stringify({ session, owner, token, install }), { mode: 0o600 })
    fs.linkSync(temp, path.join(folder, `${live}.json`))
    binding_install(path.join(folder, `${stale}.json`), {
      session: 'bbbbbbbbbbbbbbbb',
      owner,
      token,
    })
    fs.writeFileSync(path.join(folder, '.unfinished.partial'), '')

    expect(bindings_prune(folder, new Set([live]))).toBe(2)
    expect(fs.readdirSync(folder).sort()).toEqual(['.unfinished.partial', `${live}.json`])
    expect(binding_read(path.join(folder, `${live}.json`))).toEqual({ session, owner, token })
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a live link binding is kept when stale bindings are pruned', async () => {
  const { bindings_prune } = await import('./whiteboard_file')
  const { BoardRegistry } = await import('../server/board_registry')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { time_real } = await import('../shared/time')
  const key = 'a'.repeat(64)
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bindings-link-live-')))

  try {
    const linked = registry.link(owner)
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const live = registry.credential(key, session, owner)
    const file = path.join(folder, `${'b'.repeat(64)}.json`)
    binding_install(file, { session, owner, token: live })

    expect(registry.bindings_live(key).size).toBe(0)
    expect(bindings_prune(folder, registry.bindings_live(key))).toBe(1)
    expect(fs.existsSync(file)).toBe(true)
    expect(binding_read(file)).toEqual({ session, owner, token: live })
  } finally {
    registry.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('binding install succeeds in a folder that cannot be listed', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'binding-drop-')))
  const folder = path.join(root, 'drop')
  fs.mkdirSync(folder, { mode: 0o700 })
  fs.chmodSync(folder, 0o300)

  try {
    const file = path.join(folder, 'board.binding')
    let failed = false
    try {
      binding_install(file, { session, owner, token })
    } catch {
      failed = true
    }
    expect(failed).toBe(false)
    expect(binding_read(file)).toEqual({ session, owner, token })
  } finally {
    fs.chmodSync(folder, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})
