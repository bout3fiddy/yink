import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parse as toml_read } from 'smol-toml'
import { app_types } from '../shared/app_pack'
import { assert } from '../shared/assert'
import { wyhash as wyhash_portable } from './wyhash'

type BunHere = {
  readonly version: string
  readonly hash: { wyhash(bytes: Uint8Array): bigint | number }
  file(path: string): Blob
}

const bun = (globalThis as { Bun?: BunHere }).Bun

export const runtime: 'bun' | 'node' = bun === undefined ? 'node' : 'bun'

export function sleep(ms: number): Promise<void> {
  assert(Number.isFinite(ms) && ms >= 0, 'a wait is a time')
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function which(program: string, search = process.env.PATH ?? ''): string | null {
  assert(program.length > 0, 'a program has a name')
  const candidates = program.includes('/')
    ? [path.resolve(program)]
    : search.split(path.delimiter).filter(Boolean).map((folder) => path.join(folder, program))

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
    }
  }
  return null
}

export function run_sync(
  command: readonly string[],
  options: { cwd?: string; timeout_ms?: number } = {},
): { exit_code: number | null; stdout: string; stderr: string } {
  assert(command.length > 0 && command[0]!.length > 0, 'a command names its program')
  const result = spawnSync(command[0]!, command.slice(1), {
    cwd: options.cwd,
    timeout: options.timeout_ms,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { exit_code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

const wait_cell = new Int32Array(new SharedArrayBuffer(4))

export function process_arguments(pid: number): string[] | null {
  assert(Number.isInteger(pid) && pid > 0, 'a process has a number')
  if (process.platform === 'linux') {
    for (let tries = 0; tries < 20; tries += 1) {
      let text: string
      try {
        text = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      } catch {
        return null
      }
      const args = text.split('\0').filter((arg) => arg.length > 0)
      if (args.length > 0) return args
      Atomics.wait(wait_cell, 0, 0, 1)
    }
    return null
  }
  if (process.platform !== 'darwin') return null
  const ps = which('ps', `${process.env.PATH ?? ''}:/usr/bin:/bin`)
  if (ps === null) return null
  const result = run_sync([ps, '-ww', '-p', String(pid), '-o', 'args='], { timeout_ms: 2000 })
  if (result.exit_code !== 0) return null
  const args = result.stdout.trim().split(/\s+/).filter((arg) => arg.length > 0)
  return args.length > 0 ? args : null
}

export function uuid_v7(now_ms = Date.now()): string {
  assert(Number.isInteger(now_ms) && now_ms >= 0 && now_ms < 2 ** 48, 'a time in 48 bits')
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  for (let at = 0; at < 6; at++) bytes[at] = Math.floor(now_ms / 2 ** (8 * (5 - at))) % 256
  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Buffer.from(bytes).toString('hex')
  const parts = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20)]
  return [...parts, hex.slice(20)].join('-')
}

export function toml_parse(text: string): Record<string, unknown> {
  return toml_read(text) as Record<string, unknown>
}

export function wyhash(bytes: Uint8Array): bigint {
  return bun === undefined ? wyhash_portable(bytes) : BigInt(bun.hash.wyhash(bytes))
}

export async function file_blob(file: string): Promise<Blob> {
  assert(path.isAbsolute(file), 'a file is named by its whole path')
  return bun === undefined ? fs.openAsBlob(file) : bun.file(file)
}

export function parent_reader(): { read: () => number; close: () => void } | null {
  if (bun === undefined && process.platform !== 'linux') {
    return { read: () => process.ppid, close: () => {} }
  }

  if (bun !== undefined && process.platform === 'darwin') {
    const ffi_name = 'bun:ffi'
    const ffi = createRequire(import.meta.url)(ffi_name) as typeof import('bun:ffi')
    const libc = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
      getppid: { args: [], returns: 'i32' },
    })
    return { read: () => libc.symbols.getppid(), close: () => libc.close() }
  }

  return null
}

const types: Readonly<Record<string, string>> = {
  ...app_types,
  '.br': 'application/octet-stream',
  '.gz': 'application/gzip',
}

export function file_type(file: string): string {
  return types[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}
