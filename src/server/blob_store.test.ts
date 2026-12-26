import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { disk_open, session_storage, type Disk } from './storage'

test('a damaged blob index is set aside and board media is rebuilt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damaged-blob-index-'))
  try {
    const session = '0123456789abcdef'
    const one = Buffer.from('one picture kept in the default board')
    const two = Buffer.from('another picture kept in a named board')
    const shared = Buffer.from('a picture shared by both boards')
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
    const oneHash = hash(one)
    const twoHash = hash(two)
    const sharedHash = hash(shared)
    const home = disk_open(root)
    home.picture_write(oneHash, one)
    home.picture_write(sharedHash, shared)
    const named = session_storage(root).disk_board(session)
    named.picture_write(twoHash, two)
    named.picture_write(sharedHash, shared)

    const damaged = Buffer.alloc(4096, 0x5a)
    fs.writeFileSync(path.join(root, 'blobs.sqlite'), damaged)

    let reopened: Disk | undefined
    expect(() => {
      reopened = disk_open(root)
    }).not.toThrow()
    expect(reopened!.picture_hashes()).toEqual([oneHash, sharedHash].sort())
    expect(reopened!.picture_read(oneHash)).toEqual(new Uint8Array(one))
    expect(reopened!.picture_read(sharedHash)).toEqual(new Uint8Array(shared))
    reopened = session_storage(root).disk_board(session)
    expect(reopened.picture_hashes()).toEqual([sharedHash, twoHash].sort())
    expect(reopened.picture_read(twoHash)).toEqual(new Uint8Array(two))
    expect(fs.readFileSync(path.join(root, 'blobs', oneHash))).toEqual(one)
    expect(fs.readFileSync(path.join(root, 'blobs', twoHash))).toEqual(two)
    expect(fs.readFileSync(path.join(root, 'blobs', sharedHash))).toEqual(shared)
    expect(fs.readFileSync(path.join(root, 'pictures', oneHash))).toEqual(one)
    expect(fs.readFileSync(path.join(root, 'pictures', sharedHash))).toEqual(shared)
    const boardDir = path.join(root, 'sessions', session, 'pictures')
    expect(fs.readFileSync(path.join(boardDir, twoHash))).toEqual(two)
    expect(fs.readFileSync(path.join(boardDir, sharedHash))).toEqual(shared)
    const copies = fs.readdirSync(root).filter((name) => name.startsWith('blobs.sqlite'))
    expect(copies.some((name) => {
      const file = path.join(root, name)
      return name !== 'blobs.sqlite' && fs.statSync(file).isFile() &&
        fs.readFileSync(file).equals(damaged)
    })).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
