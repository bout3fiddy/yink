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
