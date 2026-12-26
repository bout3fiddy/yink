// Plain connections and datagrams, as Node's own modules give them (`node:net`, `node:dgram`),
// over the simulated network.

import { EventEmitter } from 'node:events'
import type fs from 'node:fs'
import net from 'node:net'
import { Duplex } from 'node:stream'
import { assert } from '../../shared/assert'
import { Carried } from './pieces'
import type { Program } from './program'

type Told = (...args: unknown[]) => void
// Whom to tell is the last function given, wherever a call lets it stand.
const told_of = (given: readonly unknown[]) =>
  given.filter((one): one is Told => typeof one === 'function').at(-1)
const socket_error = (code: string, syscall: string, at: string) =>
  Object.assign(new Error(`${syscall} ${code} ${at}`), { code, syscall, errno: -1 })

// One end of a plain connection. Bytes go to the other end after a moment, in order.
class Socket extends Duplex {
  remoteAddress: string | undefined
  other: Socket | null = null
  connecting = false

  // What the other end wrote, on its way.
  readonly comes: Carried

  constructor(readonly program: Program) {
    super({ allowHalfOpen: false })
    const { clock, network } = program.computer
    this.comes = new Carried(clock, program, network.pieces, (bytes) => {
      if (!this.readableEnded && !this.destroyed) this.push(bytes)
    }, 1)
  }

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: string, done: (error?: Error | null) => void): void {
    const { other } = this
    const bytes = Buffer.from(chunk)
    if (other === null) return done(socket_error('EPIPE', 'write', ''))
    other.comes.write(bytes)
    done()
  }

  override _final(done: () => void): void {
    const { other } = this
    other?.comes.write(null)
    done()
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    const { other } = this
    this.other = null
    if (other !== null) {
      const { clock } = this.program.computer
      other.comes.write(null)
      // What was written before it was closed still comes.
      const closes = () => {
        if (!other.comes.over) return void clock.after(1, other.program, closes)
        other.other = null
        other.destroy()
      }
      clock.after(1, other.program, closes)
    }
    done(error)
  }

  // To a port of a computer, or to a file one program of this computer listens at.
  connect(...given: unknown[]): this {
    const told = told_of(given)
    const first = given[0]
    const { program } = this
    program.check()
    const { computer } = program
    const { host } = computer
    if (told !== undefined) this.once('connect', told)
    this.connecting = true
    const named = typeof first === 'object' && first !== null
      ? first as { port?: number; host?: string; path?: string } : null
    const at = named?.path ?? (typeof first === 'string' ? first : undefined)
    const port = named?.port ?? (typeof first === 'number' ? first : 0)
    const name = named?.host ?? (typeof given[1] === 'string' ? given[1] : '127.0.0.1')
    const where = at ?? `${name}:${port}`
    const there = at !== undefined ? host.paths.get(at)
      : ['127.0.0.1', 'localhost'].includes(name) ? host.plain.get(port) : undefined
    // A port that answers web requests takes a plain connection too.
    const web = at === undefined && name === '127.0.0.1' && computer.network.port_taken(host, port)
    computer.clock.after(1, program, () => {
      if (this.destroyed) return
      this.connecting = false
      const open = there !== undefined && !there.program.gone
      if (!open && !web) {
        const code = at !== undefined && !this.named(at) ? 'ENOENT' : 'ECONNREFUSED'
        return void this.destroy(socket_error(code, 'connect', where))
      }
      if (open) {
        const end = new Socket(there.program)
        end.other = this
        this.other = end
        computer.clock.after(0, there.program, () => there.connected(end))
      }
      this.emit('connect')
      this.emit('ready')
    })
    return this
  }

  private named(file: string): boolean {
    const { computer, uid } = this.program
    try {
      return computer.files.find(file, uid, 'connect').node !== null
    } catch {
      return false
    }
  }

  setTimeout() { return this }
  setNoDelay() { return this }
  setKeepAlive() { return this }
  ref() { return this }
  unref() { return this }
}

export type PlainListener = { program: Program; connected: (socket: Socket) => void }

class PlainServer extends EventEmitter {
  private at: { port: number; address: string } | string | null = null
  listening = false

  constructor(private readonly program: Program, connected?: Told) {
    super()
    if (connected !== undefined) this.on('connection', connected)
  }

  listen(...given: unknown[]): this {
    const { program } = this
    program.check()
    const { computer } = program
    const { host, network, clock } = computer
    const told = told_of(given)
    if (told !== undefined) this.once('listening', told)
    const first = given[0]
    const listener = {
      program, connected: (socket: Socket) => void this.emit('connection', socket),
    }
    const failed = (code: string, where: string) => void clock.after(0, program, () =>
      this.emit('error', socket_error(code, 'listen', where)))
    if (typeof first === 'string') {
      const { folder, name, node } = computer.files.find(first, program.uid, 'listen')
      if (node !== null) failed('EADDRINUSE', first)
      else {
        const made = computer.files.node_new('file', 0o777 & ~program.umask, program.uid)
        made.socket = true
        computer.files.entry_set(folder, name, made)
        host.paths.set(first, listener)
        this.at = first
        this.opened(() => host.paths.delete(first))
      }
      return this
    }
    const asked = typeof first === 'object' && first !== null
      ? first as { port?: number; host?: string } : { port: first as number }
    const address = asked.host ?? (typeof given[1] === 'string' ? given[1] : '0.0.0.0')
    // A Mac has only this one address of its own.
    if (address.startsWith('127.') && address !== '127.0.0.1') {
      failed('EADDRNOTAVAIL', address)
      return this
    }
    const port = asked.port === 0 || asked.port === undefined
      ? network.port_free_any(host) : asked.port
    if (network.port_taken(host, port)) failed('EADDRINUSE', `${address}:${port}`)
    else {
      host.plain.set(port, listener)
      this.at = { port, address }
      this.opened(() => host.plain.delete(port))
    }
    return this
  }

  private closed_by: (() => void) | null = null

  private opened(close: () => void): void {
    const { program } = this
    this.listening = true
    this.closed_by = close
    program.closing(close)
    program.computer.clock.after(0, program, () => this.emit('listening'))
  }

  address() {
    return typeof this.at === 'string' || this.at === null ? this.at
      : { ...this.at, family: 'IPv4' }
  }

  close(told?: Told): this {
    const { program } = this
    program.check()
    this.listening = false
    this.closed_by?.()
    this.closed_by = null
    // Only a program that closes it takes the name away.
    if (typeof this.at === 'string') {
      (program.fs.api as unknown as typeof fs).rmSync(this.at, { force: true })
    }
    program.computer.clock.after(0, program, () => {
      told?.()
      this.emit('close')
    })
    return this
  }

  ref() { return this }
  unref() { return this }
}

export function net_module(program: Program) {
  const connect = (...given: unknown[]) => new Socket(program).connect(...given)
  const module = {
    connect,
    createConnection: connect,
    createServer: (...given: unknown[]) => new PlainServer(program, told_of(given)),
    Socket: function SimulatedSocket() {
      return new Socket(program)
    },
    isIP: net.isIP, isIPv4: net.isIPv4, isIPv6: net.isIPv6,
    SocketAddress: net.SocketAddress, BlockList: net.BlockList,
  }
  return { ...module, default: module }
}

// Datagrams, which nobody promises to deliver.
class DatagramSocket extends EventEmitter {
  private at: { address: string; port: number } | null = null
  private closed = false

  constructor(private readonly program: Program) {
    super()
  }

  private open(port: number, address: string, told?: Told): void {
    const { computer } = this.program
    this.at = { address, port: port || computer.network.port_free_any(computer.host) }
    const { at } = this
    computer.host.datagrams.set(at.port, { program: this.program, heard: (bytes, from) => {
      if (!this.closed) this.emit('message', bytes, from)
    } })
    this.program.closing(() => computer.host.datagrams.delete(at.port))
    computer.clock.after(0, this.program, () => {
      if (this.closed) return
      told?.()
      this.emit('listening')
    })
  }

  bind(...given: unknown[]): this {
    this.program.check()
    const named = typeof given[0] === 'object' && given[0] !== null
      ? given[0] as { port?: number; address?: string } : null
    const port = named?.port ?? (typeof given[0] === 'number' ? given[0] : 0)
    const address = named?.address ?? (typeof given[1] === 'string' ? given[1] : '0.0.0.0')
    this.open(port, address, told_of(given))
    return this
  }

  connect(_port: number, _address: string, told?: Told): void {
    this.program.check()
    this.open(0, this.program.computer.host.address, () => {
      told?.()
      this.emit('connect')
    })
  }

  address() {
    assert(this.at !== null, 'a socket not yet open has no address')
    return { ...this.at, family: 'IPv4' }
  }

  send(message: Uint8Array | string, ...rest: unknown[]): void {
    this.program.check()
    const told = told_of(rest)
    const numbers = rest.filter((one) => typeof one === 'number') as number[]
    const port = numbers.length >= 3 ? numbers[2]! : numbers[0] ?? 0
    const to = rest.find((one) => typeof one === 'string') as string | undefined
    if (this.at === null) this.open(0, '0.0.0.0')
    const { computer } = this.program
    const from = { address: computer.host.address, port: this.at!.port, family: 'IPv4' }
    computer.network.datagram(this.program.place, to ?? '', port, Buffer.from(message), from)
    if (told !== undefined) computer.clock.after(0, this.program, () => told(null))
  }

  close(told?: Told): this {
    this.closed = true
    if (this.at !== null) this.program.computer.host.datagrams.delete(this.at.port)
    this.program.computer.clock.after(0, this.program, () => {
      told?.()
      this.emit('close')
    })
    return this
  }

  setMulticastTTL() {}
  setBroadcast() {}
  addMembership() {}
  setRecvBufferSize() {}
  setSendBufferSize() {}
  ref() { return this }
  unref() { return this }
}

export function dgram_module(program: Program) {
  const module = { createSocket: () => new DatagramSocket(program) }
  return { ...module, default: module }
}
