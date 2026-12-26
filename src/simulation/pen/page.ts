// What runs in a page that draws: Yink's own hook that opens a board and keeps it in step
// (`src/client/board_store.ts`), and nothing of what is shown. The page around it, its clock and
// its connections are given by `pen.ts`.

import { b64Vecs, type TLStore } from '@tldraw/tlschema'
import { getIndexAbove, isEqual, type IndexKey } from '@tldraw/utils'
import { use_board_store } from '../../client/board_store'
import { board_loading } from '../../client/board_loading'
import { roads_install } from '../../client/roads'
import '../../shared/card_geo' // the card is a geo value every schema here reads
import { mount, useLayoutEffect } from './shim_react'

// As the page itself begins (`main_app.tsx`). Only one at an address on the internet needs it.
roads_install()

export type PageStatus = 'loading' | 'error' | 'synced-remote'
type Pushes = { added: object; updated: Record<string, [unknown, unknown]>; removed: object }
type Client = {
  readonly speculativeChanges: Pushes
  readonly pendingPushRequests: unknown[]
  readonly unsentChanges: { nextDiff?: Pushes }
  readonly isConnectedToRoom: boolean
  readonly socket: { onReceiveMessage(run: (message: unknown) => void): () => void }
}

export type PageOpen = {
  status(): PageStatus
  why(): string
  store(): TLStore | null
  // What of the drawing here the board has not answered for, in words. Empty when it is all.
  unanswered(): string
  connected(): boolean
  whole(): boolean
  heard(run: (message: unknown) => void): void
  end(): void
}

// What a change comes to. One that was undone before it was sent comes to nothing.
const changes = ({ added, updated, removed }: Pushes): string[] => [
  ...Object.keys(added).map((id) => `added ${id}`),
  ...Object.entries(updated).flatMap(([id, [from, to]]) =>
    isEqual(from, to) ? [] : `updated ${id}`),
  ...Object.keys(removed).map((id) => `removed ${id}`),
]

// How the canvas puts shapes in order, and packs a stroke's samples.
export const index_above = (index: string | null): string =>
  getIndexAbove(index as IndexKey | null)
export const points_pack = (points: { x: number; y: number; z: number }[]): string =>
  b64Vecs.encodePoints(points)

// `stored` is given each store the board is opened into, before anything is drawn in it.
export function page_open(
  screen: 'draw' | 'guest',
  session: string,
  stored: (store: TLStore) => void,
): PageOpen {
  const client = () => (globalThis as { tlsync?: Client }).tlsync ?? null
  let board: ReturnType<typeof use_board_store> = { status: 'loading' }
  const end = mount(() => {
    const now = use_board_store(screen, session)
    const held = now.status === 'synced-remote' ? now.store : null
    useLayoutEffect(() => {
      if (held !== null) stored(held)
    }, [held])
    return now
  }, (now) => {
    board = now
  })
  const store = () => board.status === 'synced-remote' ? board.store : null
  return {
    status: () => board.status,
    why: () => board.status === 'error' ? board.error.message : '',
    store,
    unanswered: () => {
      const now = client()
      if (now === null) return ''
      const { nextDiff } = now.unsentChanges
      const left = changes(now.speculativeChanges)
      if (now.pendingPushRequests.length > 0) left.push('sent')
      if (nextDiff !== undefined && changes(nextDiff).length > 0) left.push('not sent')
      return left.slice(0, 5).join(', ')
    },
    connected: () => client()?.isConnectedToRoom ?? false,
    whole: () => {
      const held = store()
      return held !== null && (board_loading(held)?.whole.get() ?? true)
    },
    heard: (run) => void client()?.socket.onReceiveMessage(run),
    end,
  }
}
