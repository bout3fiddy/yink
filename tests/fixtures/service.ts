// The HTTP listener, machine key and registry all start cold on the same private
// directory. Only the clients keep their credentials and unsent retries across a restart.
import { expect } from 'bun:test'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BoardRegistry } from '../../src/server/board_registry'
import { server_start } from '../../src/server/http'
import { guests_reset, guests_store } from '../../src/server/http_guest_gate'
import { pairing_create } from '../../src/server/pairing'
import { disk_open, session_storage } from '../../src/server/storage'
import { machine_key } from '../../src/server/whiteboard_keys'
import {
  guest_cookie_plain,
  path_multiplayer,
  type GuestDraftView,
} from '../../src/shared/multiplayer'
import { time_real } from '../../src/shared/time'
import { whiteboard_path, whiteboard_protocol } from '../../src/shared/whiteboard'

async function listen(root: string) {
  const disk = disk_open(root)
  const registry = BoardRegistry.open({
    disk,
    ...session_storage(root),
    time: time_real,
    id_create: () => randomBytes(8).toString('hex'),
  })
  try {
    const key = machine_key(disk)
    const page = { bytes: new TextEncoder().encode('<html></html>'), type: 'text/html' }
    const server = await server_start({
      registry,
      port: 0,
      hostname: '127.0.0.1',
      machine_key: key,
      pairing: pairing_create('127.0.0.1', 5173),
      static_files: new Map([['/index.html', page]]),
      on_fatal: (error) => { throw error },
    })
    return {
      origin: `http://127.0.0.1:${server.port}`,
      key,
      async close() {
        await server.stop(true)
        // No final save. A receipt must already be on disk before the server replies.
        registry.destroy()
      },
    }
  } catch (error) {
    registry.destroy()
    throw error
  }
}

type Headers = Record<string, string>
type Visit = (path: string, body?: object, headers?: Headers) => Promise<Response>

export async function reply<T>(pending: Promise<Response>, status = 200): Promise<T> {
  const response = await pending
  expect(response.status, new URL(response.url).pathname).toBe(status)
  return response.json() as Promise<T>
}

async function clients(visit: Visit, key: string, root: string) {
  const machine = { authorization: `Bearer ${key}` }
  const protocol = whiteboard_protocol
  const owner = 'service-agent'
  const linked = visit(whiteboard_path + 'link', { protocol, owner }, machine)
  const { session, token } = await reply<{ session: string; token: string }>(linked)
  expect(session).toMatch(/^[a-f0-9]{16}$/)
  const binding = { authorization: `Bearer ${token}`, 'x-board-owner': owner }
  const query = `?session=${session}`
  const people = (action: string, body?: object, headers?: Headers) =>
    visit(`${path_multiplayer}/${action}${query}`, body, headers)
  const { code } = await reply<{ code: string }>(people('invite', {}))
  const knock = people('knock', { code, name: 'Sam' })
  const { id, secret } = await reply<{ id: string; secret: string }>(knock)
  const admitted = people('admit', { knock_id: id })
  const { guest } = await reply<{ guest: { id: string } }>(admitted)
  const poll = await people('knock/poll', { id, secret })
  expect(poll.status).toBe(200)
  const cookie = poll.headers.get('set-cookie')?.split(';')[0]
  expect(await poll.json()).toMatchObject({ state: 'admitted', guest })
  if (!cookie?.startsWith(guest_cookie_plain + '=')) throw Error('Missing guest cookie')
  const as_guest = (action: string, body?: object) => people(action, body, { cookie })
  const agent = (action: string, body?: object) =>
    visit(whiteboard_path + action + query, body, binding)
  const delivery = whiteboard_path + 'poll' + query + '&protocol=' + protocol
  return {
    file: path.join(root, 'sessions', session, 'events.state'),
    people,
    as_guest,
    kick: () => people('kick', { guest_id: guest.id }),
    members: (body: object) => visit(whiteboard_path + 'members' + query, body, machine),
    chat: () => visit(whiteboard_path + 'chat' + query),
    poll: () => visit(delivery, undefined, binding),
    ack: (body: object) => agent('ack', body),
    say: (body: object) => agent('say', body),
    async decision(text: string) {
      const { draft } = await reply<{ draft: GuestDraftView }>(as_guest('draft', { text }))
      expect(draft).toMatchObject({ state: 'pending', text, guest_id: guest.id })
      return { draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept' }
    },
  }
}

type Clients = Awaited<ReturnType<typeof clients>>

export async function service(run: (board: Clients, reopen: () => Promise<void>) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-service-'))
  const previous = guests_store()
  let server: Awaited<ReturnType<typeof listen>> | undefined
  const reopen = async () => {
    await server?.close()
    server = undefined
    guests_reset()
    server = await listen(root)
  }
  const visit: Visit = (route, body, headers) => {
    if (!server) throw Error('No board listener')
    return fetch(server.origin + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  }
  try {
    await reopen()
    await run(await clients(visit, server!.key, root), reopen)
  } finally {
    await server?.close()
    guests_reset(previous)
    fs.rmSync(root, { force: true, recursive: true })
  }
}
