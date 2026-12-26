// What a program gets for each of the runtime's modules it asks for by name. Those that reach the
// outside are simulated; those that only compute are the real ones. One that is neither fails, so
// a new way out of Yink is noticed at once.

import async_hooks from 'node:async_hooks'
import buffer from 'node:buffer'
import crypto from 'node:crypto'
import events from 'node:events'
import { createRequire } from 'node:module'
import path from 'node:path'
import querystring from 'node:querystring'
import readline from 'node:readline'
import stream from 'node:stream'
import stream_promises from 'node:stream/promises'
import string_decoder from 'node:string_decoder'
import url from 'node:url'
import util from 'node:util'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { assert } from '../../shared/assert'
import { http_module } from './node_http'
import { child_process_module } from './programs'
import { database_module, database_node_module, type Program } from './program'
import { dgram_module, net_module } from './sockets'

const plain: Record<string, unknown> = {
  async_hooks, buffer, events, path, querystring, readline, stream,
  'stream/promises': stream_promises, string_decoder, url, util, vm, zlib,
}

// Bytes in front of a private key's own thirty-two, in the form the runtime reads keys in.
const key_heads: Record<string, string> = {
  ed25519: '302e020100300506032b657004220420', x25519: '302e020100300506032b656e04220420',
}

function crypto_module(program: Program) {
  const randomBytes = (count: number, told?: (error: null, bytes: Buffer) => void) => {
    const bytes = program.random_bytes(count)
    if (told === undefined) return bytes
    program.computer.clock.after(0, program, () => told(null, bytes))
    return undefined
  }
  const fill = <T extends NodeJS.ArrayBufferView>(view: T): T => {
    const bytes = program.random_bytes(view.byteLength)
    new Uint8Array(view.buffer, view.byteOffset, view.byteLength).set(bytes)
    return view
  }
  // A key pair drawn from the run's own chance, so a run repeated meets the same keys.
  const pair = (kind: string, options: { namedCurve?: string } = {}) => {
    const head = key_heads[kind]
    if (head !== undefined) {
      const der = Buffer.concat([Buffer.from(head, 'hex'), program.random_bytes(32)])
      const privateKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
      return { privateKey, publicKey: crypto.createPublicKey(privateKey) }
    }
    if (kind !== 'ec' || !/^(P-256|prime256v1)$/.test(options.namedCurve ?? '')) {
      throw program.not_simulated(`a new key of the kind ${kind}`)
    }
    const curve = crypto.createECDH('prime256v1')
    curve.setPrivateKey(program.random_bytes(32))
    const open = curve.getPublicKey()
    const jwk = {
      kty: 'EC', crv: 'P-256', d: curve.getPrivateKey('base64url'),
      x: open.subarray(1, 33).toString('base64url'), y: open.subarray(33).toString('base64url'),
    }
    const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' })
    return { privateKey, publicKey: crypto.createPublicKey(privateKey) }
  }
  const exported = (made: ReturnType<typeof pair>, options: Record<string, unknown> = {}) => {
    const as = (key: crypto.KeyObject, how: unknown) =>
      how === undefined ? key : key.export(how as { type: 'pkcs8'; format: 'pem' })
    return {
      publicKey: as(made.publicKey, options.publicKeyEncoding),
      privateKey: as(made.privateKey, options.privateKeyEncoding),
    }
  }
  const module = {
    ...crypto,
    randomBytes,
    randomFillSync: fill,
    randomFill: (view: Buffer, told: (error: null, bytes: Buffer) => void) =>
      program.computer.clock.after(0, program, () => told(null, fill(view))),
    getRandomValues: fill,
    randomUUID: () => program.random_uuid(),
    randomInt: (low: number, high?: number) =>
      high === undefined ? program.random.below(low) : program.random.between(low, high - 1),
    webcrypto: program.globals().crypto,
    generateKeyPairSync: (kind: string, options?: Record<string, unknown>) =>
      exported(pair(kind, options), options),
    generateKeyPair: (kind: string, options: Record<string, unknown>,
      told: (error: null, open: unknown, secret: unknown) => void) => {
      const made = exported(pair(kind, options), options)
      program.computer.clock.after(0, program, () => told(null, made.publicKey, made.privateKey))
    },
    createECDH: (name: string) => {
      const curve = crypto.createECDH(name)
      curve.generateKeys = ((...given: []) => {
        curve.setPrivateKey(program.random_bytes(name === 'secp384r1' ? 48 : 32))
        return curve.getPublicKey(...given)
      }) as typeof curve.generateKeys
      return curve
    },
  }
  return { ...module, default: module }
}

// The one more place a computer has in a network laid over the others (`tailnet.ts`).
const tunnel = (address: string | null) => address !== null && {
  utun4: [{
    address, netmask: '255.255.255.255', family: 'IPv4', mac: '00:00:00:00:00:00',
    internal: false, cidr: `${address}/32`,
  }],
}

function os_module(program: Program) {
  const { computer } = program
  const { host } = computer
  const module = {
    homedir: () => (program.globals_env().HOME ?? computer.home),
    tmpdir: () => (program.globals_env().TMPDIR ?? '/tmp').replace(/(.)\/$/, '$1'),
    platform: () => 'darwin',
    arch: () => 'arm64',
    hostname: () => `${host.name}.local`,
    type: () => 'Darwin',
    release: () => '25.0.0',
    EOL: '\n',
    uptime: () => 1000 + computer.clock.elapsed_ms() / 1000,
    loadavg: () => [1, 1, 1],
    totalmem: () => 24 * 2 ** 30,
    freemem: () => 8 * 2 ** 30,
    cpus: () => Array.from({ length: 10 }, () => ({ model: 'Apple M4', speed: 2400, times: {} })),
    availableParallelism: () => 10,
    userInfo: () => ({
      uid: computer.uid, gid: 20, username: computer.user, homedir: computer.home,
      shell: '/bin/zsh',
    }),
    networkInterfaces: () => ({
      lo0: [{
        address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00',
        internal: true, cidr: '127.0.0.1/8',
      }],
      ...(host.reach === 'up' && {
        en0: [{
          address: host.address, netmask: '255.255.255.0', family: 'IPv4',
          mac: '02:00:00:00:00:01', internal: false, cidr: `${host.address}/24`,
        }],
      }),
      ...tunnel(computer.network.overlay?.(host) ?? null),
    }),
    constants: { signals: { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 } },
  }
  return { ...module, default: module }
}

function timers_module(program: Program) {
  const wait = (set: (done: () => void) => unknown, clear: (one: unknown) => void) =>
    (value: unknown, options?: { signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const signal = options?.signal
        const stop = () => {
          clear(one)
          reject(Object.assign(new Error('The operation was aborted'), {
            name: 'AbortError', code: 'ABORT_ERR', cause: signal?.reason,
          }))
        }
        const one = set(() => {
          signal?.removeEventListener('abort', stop)
          resolve(value)
        })
        if (signal?.aborted) return stop()
        signal?.addEventListener('abort', stop, { once: true })
      })
  const clear = (one: unknown) => program.timer_clear(one)
  const module = {
    setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) =>
      wait((done) => program.timer(done, ms, false, []), clear)(value, options),
    setImmediate: (value?: unknown, options?: { signal?: AbortSignal }) =>
      wait((done) => program.immediate(done, []), clear)(value, options),
  }
  return { ...module, default: module }
}

// A part of the program that runs beside it (`node:worker_threads`): a copy of its own, told and
// answering by messages, that ends when the program does.
export type ThreadStart = (program: Program, script: string, port: unknown) => void

function threads_module(program: Program, thread: ThreadStart | null, port: unknown) {
  class Worker extends events.EventEmitter {
    private readonly beside: Program
    private readonly port = new events.EventEmitter()

    constructor(script: string | URL) {
      super()
      if (thread === null) throw program.not_simulated('a thread of a thread')
      const { computer } = program
      const file = script instanceof URL ? url.fileURLToPath(script) : script
      this.beside = computer.start_beside(program, path.basename(file))
      const { clock } = computer
      Object.assign(this.port, {
        postMessage: (message: unknown) => {
          const copy = structuredClone(message)
          clock.after(1, program, () => this.emit('message', copy))
        },
      })
      this.beside.on_end.add(({ code, error }) => {
        if (program.gone) return
        clock.after(0, program, () => {
          if (error !== null) this.emit('error', error)
          this.emit('exit', code ?? 1)
        })
      })
      clock.after(1, this.beside, () => thread(this.beside, file, this.port))
    }

    postMessage(message: unknown): void {
      program.check()
      const copy = structuredClone(message)
      const { clock, random } = program.computer
      clock.after(1 + random.below(30), this.beside, () => this.port.emit('message', copy))
    }

    async terminate(): Promise<number> {
      this.beside.finish({ code: 1, signal: null, error: null })
      return 1
    }

    ref() { return this }
    unref() { return this }
  }
  const module = { Worker, parentPort: port, isMainThread: port === null, threadId: 0 }
  return { ...module, default: module }
}

// A name that is not whole starts at the program's own folder.
function path_module(program: Program) {
  const resolve = (...parts: string[]) => path.resolve(program.cwd, ...parts)
  const relative = (from: string, to: string) => path.relative(resolve(from), resolve(to))
  const own = { ...path, resolve, relative }
  return { ...own, posix: own, default: own }
}

export type Require = (name: string) => unknown

export function require_make(
  program: Program,
  thread: ThreadStart | null = null,
  port: unknown = null,
): Require {
  const made = new Map<string, unknown>()
  const make = (name: string): unknown => {
    if (name === 'path') return path_module(program)
    if (name in plain) return plain[name]
    if (name === 'fs') return program.fs.api
    if (name === 'fs/promises') return program.fs.api.promises
    if (name === 'os') return os_module(program)
    if (name === 'crypto') return crypto_module(program)
    if (name === 'child_process') return child_process_module(program)
    if (name === 'net') return net_module(program)
    if (name === 'dgram') return dgram_module(program)
    if (name === 'http' || name === 'https') return http_module(program)
    if (name === 'timers/promises') return timers_module(program)
    if (name === 'worker_threads') return threads_module(program, thread, port)
    if (name === 'perf_hooks') return { performance: program.globals().performance }
    if (name === 'module') {
      return { createRequire: () => own, default: { createRequire: () => own } }
    }
    const { runtime } = program
    if (name === 'bun:sqlite' && runtime === 'bun') return database_module(program)
    if (name === 'sqlite' && runtime === 'node') return database_node_module(program)
    if (name === 'bun:ffi') {
      // Only the one question Yink asks of the system: who started this program.
      return { dlopen: () => ({
        symbols: { getppid: () => program.parent?.pid ?? 1 }, close: () => {},
      }) }
    }
    // Loaded by libraries for what no test of ours reaches yet: said when it is.
    if (['tls', 'dns', 'dns/promises'].includes(name)) return unsimulated(program, name)
    // Small native helpers a package looks for and does without.
    const none = Object.assign(new Error(`Cannot find module '${name}'`), {
      code: 'MODULE_NOT_FOUND',
    })
    if (!name.includes(':') && !real_modules.has(name)) throw none
    throw program.not_simulated(`the module ${name}`)
  }
  const own: Require = (given) => {
    assert(typeof given === 'string', 'a module is asked for by name')
    const name = given.replace(/^node:/, '')
    if (!made.has(name)) made.set(name, make(name))
    return made.get(name)
  }
  return own
}

const real_modules = new Set(
  createRequire(import.meta.url)('node:module').builtinModules as string[])

function unsimulated(program: Program, name: string): unknown {
  const trap = (at: string): unknown => new Proxy(function missing() {}, {
    get: (_own, key) => {
      if (typeof key === 'symbol' || key === '__esModule') return undefined
      if (key === 'default' || key === 'promises') return trap(at)
      return trap(`${at}.${key}`)
    },
    apply: () => {
      throw program.not_simulated(at)
    },
    construct: () => {
      throw program.not_simulated(at)
    },
  })
  return trap(name)
}
