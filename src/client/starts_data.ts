// How the agents started from an offer do (shared/starts.ts), for the offers a page shows: one
// read for them all, held by the computer until it changes, while one is on screen; and the
// person's press.

import { useSyncExternalStore } from 'react'
import { path_starts, starts_parse, type StartAsk, type StartsShown } from '../shared/starts'
import { device_token } from './chat_delivery'
import { feed_readers, use_feed } from './feed_readers'
import { list_poll, list_read } from './list_poll'
import { page_write, reply_unused } from './page_generation'

let starts: StartsShown | null = null
const listeners = new Set<() => void>()
let stop: (() => void) | null = null
const starts_read = list_read(path_starts)

function publish(next: StartsShown): void {
  starts = next
  for (const listener of listeners) listener()
}

function rest(): void {
  stop?.()
  stop = null
}

const readers = feed_readers({
  wake: () => {
    rest()
    stop = list_poll({ read: starts_read, parse: starts_parse, show: publish })
  },
  rest,
  hidden: rest,
})

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Null until the computer has said.
export function use_starts(on: boolean): StartsShown | null {
  const shown = useSyncExternalStore(subscribe, () => starts)
  use_feed(readers, on)
  return shown
}

export type StartOutcome = 'started' | 'unpaired' | 'refused'

export async function start_press(ask: StartAsk): Promise<StartOutcome> {
  const token = device_token()
  const headers = { 'content-type': 'application/json', ...(token && { 'x-board-device': token }) }
  try {
    const response = await page_write(path_starts, {
      method: 'POST', cache: 'no-store', redirect: 'error', headers, body: JSON.stringify(ask),
    })
    if (response.ok) {
      reply_unused(response)
      return 'started'
    }
    const refusal = (await response.json().catch(() => null)) as { code?: unknown } | null
    return refusal?.code === 'unpaired' ? 'unpaired' : 'refused'
  } catch {
    return 'refused'
  }
}
