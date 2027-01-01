import { execFile } from 'node:child_process'
import dgram from 'node:dgram'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { PortStore } from './home_file'
import { time_real, type Time, type TimerHandle } from '../shared/time'
import type { PortMapDeps, Route } from './port_map'

const route_wait_ms = 2000
const answers_max = 8
const answer_bytes_max = 4096
const search_to = { address: '239.255.255.250', port: 1900 } as const

const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/

function said(command: string, args: string[]): Promise<string> {
  assert(command.startsWith('/'), 'a program is run by its whole path')
  assert(args.length > 0 && args.length <= 8, 'a few plain words')
  return new Promise((done) => {
    execFile(command, args, { timeout: route_wait_ms, encoding: 'utf8' }, (error, out) => {
      done(error === null ? out : '')
    })
  })
}

function local_toward(gateway: string): Promise<string | null> {
  assert(ipv4.test(gateway), 'a router has an IPv4 address')
  return new Promise((done) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', () => {
      socket.close()
      done(null)
    })
    socket.connect(9, gateway, () => {
      const { address } = socket.address()
      socket.close()
      done(ipv4.test(address) ? address : null)
    })
  })
}

export async function route_read(platform: string = process.platform): Promise<Route | null> {
  assert(typeof platform === 'string', 'a platform is named')
  const out =
    platform === 'darwin'
      ? await said('/sbin/route', ['-n', 'get', 'default'])
      : await said('/sbin/ip', ['-4', 'route', 'show', 'default'])
  const gateway = route_gateway(out)
  if (gateway === null) return null
  const local = await local_toward(gateway)
  if (local === null) return null
  assert(ipv4.test(local), 'a route has an IPv4 address at both ends')
  const mac = mac_read(
    platform === 'darwin'
      ? await said('/usr/sbin/arp', ['-n', gateway])
      : await said('/sbin/ip', ['neigh', 'show', gateway]),
  )
  return mac === null ? { gateway, local } : { gateway, local, mac }
}

export function mac_read(out: string): string | null {
  assert(typeof out === 'string', 'what a program said is text')
  const found = /(?:^|\s)((?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2})(?:\s|$)/i.exec(out)?.[1]
  if (found === undefined) return null
  const mac = found.toLowerCase().split(':').map((part) => part.padStart(2, '0')).join(':')
  assert(mac.length === 17, 'six pairs and five colons')
  return mac
}

export function route_gateway(out: string): string | null {
  assert(typeof out === 'string', 'what a program said is text')
  const named = /^\s*gateway:\s*(\S+)\s*$/m.exec(out)?.[1] ?? /^default via (\S+)/m.exec(out)?.[1]
  return named !== undefined && ipv4.test(named) ? named : null
}

function udp<T>(
  time: Time,
  host: string,
  port: number,
  bytes: Uint8Array,
  wait_ms: number,
  read: (answer: Uint8Array) => T | null,
): Promise<T | null> {
  assert(ipv4.test(host) && port > 0 && port <= 0xffff, 'a router and its port')
  assert(wait_ms > 0 && wait_ms <= 5000, 'a router answers soon or not at all')
  return new Promise<T | null>((done) => {
    const socket = dgram.createSocket('udp4')
    let phase: 'waiting' | 'retried' | 'closed' = 'waiting'
    let again: TimerHandle | undefined
    const end = (answer: T | null) => {
      if (phase === 'closed') return
      phase = 'closed'
      time.timeout_clear(timer)
      if (again !== undefined) time.timeout_clear(again)
      socket.removeAllListeners()
      socket.on('error', () => undefined)
      socket.close()
      done(answer)
    }
    const timer = time.timeout_set(() => end(null), wait_ms)
    socket.on('error', () => end(null))
    socket.on('message', (message, from) => {
      if (from.address !== host || from.port !== port) return
      const answer = read(new Uint8Array(message))
      if (answer !== null) end(answer)
    })
    socket.send(bytes, port, host, (error) => {
      if (error) end(null)
    })
    again = time.timeout_set(() => {
      if (phase !== 'waiting') return
      phase = 'retried'
      socket.send(bytes, port, host, () => undefined)
    }, wait_ms / 3)
  })
}

function search_at(
  time: Time, to: string, gateway: string, text: string, wait_ms: number,
): Promise<string[]> {
  assert(ipv4.test(gateway) && ipv4.test(to), 'a search goes to an address, for a router')
  assert(wait_ms > 0 && wait_ms <= 5000, 'a search is short')
  return new Promise<string[]>((done) => {
    const socket = dgram.createSocket('udp4')
    const answers: string[] = []
    let phase: 'collecting' | 'closed' = 'collecting'
    const end = () => {
      if (phase === 'closed') return
      phase = 'closed'
      time.timeout_clear(timer)
      socket.removeAllListeners()
      socket.on('error', () => undefined)
      socket.close()
      assert(answers.length <= answers_max, 'a search hears a few answers')
      done(answers)
    }
    const timer = time.timeout_set(end, wait_ms)
    socket.on('error', end)
    socket.on('message', (message, from) => {
      if (phase !== 'collecting' || from.address !== gateway) return
      if (answers.length >= answers_max || message.length > answer_bytes_max) return
      answers.push(message.toString('latin1'))
    })
    socket.send(text, search_to.port, to, (error) => {
      if (error) end()
    })
  })
}

async function search(
  time: Time, gateway: string, bytes: Uint8Array, wait_ms: number,
): Promise<string[]> {
  assert(ipv4.test(gateway), 'a router has an IPv4 address')
  assert(bytes.length > 0 && bytes.length <= answer_bytes_max, 'a search is one small datagram')
  const all = `${search_to.address}:${search_to.port}`
  const text = new TextDecoder().decode(bytes)
  const to_router = text.replace(all, `${gateway}:${search_to.port}`)
  const direct = search_at(time, gateway, gateway, to_router, wait_ms)
  const wide = search_at(time, search_to.address, gateway, text, wait_ms)
  const [first, second] = await Promise.all([direct, wide])
  return [...first, ...second]
}

function fetch_home(url: string, init: RequestInit): Promise<Response> {
  assert(url.startsWith('http://'), 'a router is asked over plain http, at home')
  assert(init.method === 'GET' || init.method === 'POST', 'read, or given an order')
  const proxied = [process.env.http_proxy, process.env.HTTP_PROXY, process.env.all_proxy,
    process.env.ALL_PROXY].some((value) => typeof value === 'string' && value.trim() !== '')
  if (proxied) return Promise.reject(new Error('a proxy stands between'))
  return fetch(url, init)
}

export const ways_file = 'ways_open.json'

export function port_map_deps(
  log: (line: string) => void, directory: string, ports: PortStore, time: Time = time_real,
): PortMapDeps {
  assert(typeof log === 'function', 'what is found is said')
  assert(path.isAbsolute(directory), 'the ways open are kept in the data directory')
  return {
    route: () => route_read(),
    udp: (...args) => udp(time, ...args),
    search: (...args) => search(time, ...args),
    fetch: fetch_home,
    nonce: () => crypto.getRandomValues(new Uint8Array(12)),
    time,
    log,
    ports,
  }
}
