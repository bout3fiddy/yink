// Intercepts one page's `/sync` WebSocket so a journey can drop commit answers while pushes
// still reach the Mac, take the page offline, and let it reconnect on its own.

import type { Page, WebSocketRoute } from '@playwright/test'
import { path_sync } from '../src/shared/constants'

type SyncMode = 'pass' | 'drop_answers' | 'offline'

export type SyncSocket = Pick<WebSocketRoute, 'onMessage' | 'onClose' | 'send' | 'close'>
export type SyncClientRoute = SyncSocket & { connectToServer(): SyncSocket }

type SyncMessage = {
  type?: string
  clientClock?: number
  nextClientClock?: number
  diff?: Record<string, unknown>
  data?: SyncMessage[]
}

export type SyncGate = {
  readonly state: {
    acks_passed: number
    acks_dropped: number
    connects: number
    last_next_clock: number | undefined
    readonly pushes: Record<string, unknown>[]
  }
  drop_answers(): void
  offline(): Promise<void>
  reconnect(): void
}

function items_of(parsed: SyncMessage): SyncMessage[] {
  return parsed.type === 'data' && Array.isArray(parsed.data) ? parsed.data : [parsed]
}

// Wires the fault controller onto any route matching Playwright's WebSocketRoute shape.
export function sync_gate_controller() {
  let mode: SyncMode = 'pass'
  const open = new Set<{ socket: SyncClientRoute; server: SyncSocket }>()
  const state: SyncGate['state'] = {
    acks_passed: 0,
    acks_dropped: 0,
    connects: 0,
    last_next_clock: undefined,
    pushes: [],
  }

  function handle(socket: SyncClientRoute): void {
    if (mode === 'offline') {
      void socket.close()
      return
    }
    const server = socket.connectToServer()
    const pair = { socket, server }
    const diff_clocks = new Set<number>()
    let closed = false
    const close_both = () => {
      if (closed) return
      closed = true
      open.delete(pair)
      void server.close()
      void socket.close()
    }
    open.add(pair)
    socket.onMessage((message) => {
      if (mode === 'offline') return
      if (typeof message === 'string') {
        const parsed = JSON.parse(message) as SyncMessage
        if (parsed.type === 'push' && parsed.diff) {
          state.pushes.push(parsed.diff)
          if (typeof parsed.clientClock === 'number') diff_clocks.add(parsed.clientClock)
        }
      }
      server.send(message)
    })
    server.onMessage((message) => {
      if (mode === 'offline') return
      if (typeof message === 'string') {
        const parsed = JSON.parse(message) as SyncMessage
        if (parsed.type === 'connect') {
          state.connects += 1
          state.last_next_clock = parsed.nextClientClock
        }
        const items = items_of(parsed)
        const results = items.filter((item) => item.type === 'push_result')
        if (mode === 'drop_answers') {
          if (results.length > 0) {
            for (const item of results) {
              if (typeof item.clientClock === 'number' && diff_clocks.delete(item.clientClock)) {
                state.acks_dropped += 1
              }
            }
            return
          }
          if (items.some((item) => item.type === 'patch')) return
        } else {
          for (const item of results) {
            if (typeof item.clientClock === 'number' && diff_clocks.delete(item.clientClock)) {
              state.acks_passed += 1
            }
          }
        }
      }
      socket.send(message)
    })
    socket.onClose(close_both)
    server.onClose(close_both)
  }

  const gate: SyncGate = {
    state,
    drop_answers() {
      mode = 'drop_answers'
    },
    async offline() {
      mode = 'offline'
      const active = [...open]
      open.clear()
      await Promise.all(active.flatMap(({ socket, server }) => [socket.close(), server.close()]))
    },
    reconnect() {
      mode = 'pass'
    },
  }
  return { gate, handle }
}

export async function sync_gate(page: Page): Promise<SyncGate> {
  const { gate, handle } = sync_gate_controller()
  await page.routeWebSocket((url) => url.pathname === path_sync, handle)
  return gate
}
