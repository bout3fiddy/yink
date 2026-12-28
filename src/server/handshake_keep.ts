// Keeps this Mac reachable from any network while the board runs, through its handshake server
// (src/relay/worker.ts): the handshake server is asked of the phone book once and kept beside the
// name; a listener on loopback takes what comes through it, treating every request as from
// elsewhere (http.ts, relay_origin); and one connection to the handshake server, kept open, carries
// visitors to that listener (relay_client.ts). Without a name from `yink install` nothing is
// asked.

import path from 'node:path'
import type { App } from '../shared/app_pack'
import type { Server } from '../runtime/serve'
import { assert, AssertionError } from '../shared/assert'
import type { Time } from '../shared/time'
import { handshake_ensure, identity_read, type Names } from './own_name'
import { RelayClient } from './relay_client'

export type HandshakeDeps = {
  readonly directory: string
  readonly names: Names
  readonly time: Time
  // The build of the app this board serves, by its id, which the handshake server is told.
  readonly app: Promise<App>
  // Opens the listener the handshake server's connection reaches, for requests from this origin.
  readonly listen: (relay_origin: string) => Promise<Server<unknown>>
  readonly log: (line: string) => void
  // Whether this Mac can meet its devices itself (direct.ts): the handshake server is told, and
  // then carries nothing of the board.
  readonly direct?: () => Promise<boolean>
}

export type HandshakeKeep = {
  // The handshake server's address while this computer is connected to it: the QR may lead there.
  origin(): string | null
  servers(): Server<unknown>[]
}

const ask_again_ms = 60_000
// Until install has named this Mac, the name is looked for often: install waits on the handshake
// server.
const look_again_ms = 5_000

export function handshake_keep(deps: HandshakeDeps): HandshakeKeep {
  assert(path.isAbsolute(deps.directory), 'the data directory is an absolute path')
  type Startup =
    | { phase: 'looking' | 'waiting' | 'backoff' }
    | { phase: 'serving'; server: Server<unknown> }
    | { phase: 'running'; server: Server<unknown>; origin: string; client: RelayClient }
  let startup: Startup = { phase: 'looking' }
  let refused_why: string | null = null

  const look = async () => {
    assert(!('server' in startup), 'a handshake server opens once')
    startup = { phase: 'looking' }
    const handshake = await handshake_ensure(deps.directory, deps.names).catch((error: Error) => {
      deps.log(`handshake: ${error.message}`)
      return null
    })
    let server: Server<unknown> | null = null

    try {
      const identity = identity_read(deps.directory)

      if (handshake === null || identity === null || 'refused' in identity) {
        const why = identity !== null && 'refused' in identity ? identity.refused : null
        if (why !== null && why !== refused_why) deps.log(`handshake: ${why}`)
        refused_why = why
        startup = { phase: identity === null ? 'waiting' : 'backoff' }
        const delay = startup.phase === 'waiting' ? look_again_ms : ask_again_ms
        deps.time.timeout_set(look, delay, true)
        return
      }

      const origin = `https://${handshake}`
      server = await deps.listen(origin)
      startup = { phase: 'serving', server }
      assert(
        server.hostname === '127.0.0.1',
        'the handshake server reaches only a loopback listener',
      )
      assert(server.port > 0, 'the handshake server reaches a listener already listening')
      const client = new RelayClient({
        handshake_url: `wss://${handshake}/.relay/mac`,
        secret: identity.secret,
        local: `http://127.0.0.1:${server.port}`,
        time: deps.time,
        app: await deps.app,
        direct: (await deps.direct?.()) ?? false,
        log: deps.log,
      })
      startup = { phase: 'running', origin, client, server }
    } catch (error) {
      if (error instanceof AssertionError) throw error
      if (server !== null) {
        await server.stop(true).catch((stopped: Error) => deps.log(`handshake: ${stopped.message}`))
      }
      deps.log(`handshake: ${error instanceof Error ? error.message : String(error)}`)
      startup = { phase: 'backoff' }
      deps.time.timeout_set(look, ask_again_ms, true)
    }
  }

  void look()
  return {
    origin: () => (startup.phase === 'running' && startup.client.up ? startup.origin : null),
    servers: () => ('server' in startup ? [startup.server] : []),
  }
}
