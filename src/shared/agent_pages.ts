// Which page an agent's chat is about, and which chat a page is about, so the chat on screen and
// the page in front agree. An agent works where it was asked, on the page the person was on as
// they sent it, and draws where its answer moved the canvas; the last of these is the page it
// last worked on. A page is the page of the agent that worked there last. An agent belongs to
// the folder of the first page it worked on, the page it was started on.
//
// On 2026-12-18 Nanda opened an agent's chat and another page showed: the chat and the page were
// chosen apart, each kept by itself on each device, and an agent pressed on Home opened its
// board on whatever page that device was last on.

import { assert } from './assert'
import { chat_of, type Joined, type Who } from './board_news'

// A request, as far as this reads it: who took it, its words, where it was sent from and where
// its answer drew.
export type WorkedItem = {
  readonly claim?: Who
  readonly text: string | null
  readonly created_at_ms: number
  readonly page?: string
  readonly canvas_page?: string
}

export type WorkPlaces = {
  // Each chat, by the id of the agent that began it: the first page it worked on and the last.
  readonly first: ReadonlyMap<string, string>
  readonly last: ReadonlyMap<string, string>

  // Each page: the chat that worked there last.
  readonly by_page: ReadonlyMap<string, string>
}

function page_worked(item: WorkedItem): string | null {
  const page = item.canvas_page ?? item.page ?? null
  assert(page === null || page.length > 0, 'a page worked on is named')
  assert(Number.isFinite(item.created_at_ms), 'a request was sent at a time')
  return page
}

// Read from the board's requests, oldest first. A request nobody has taken that names no agent
// is in no chat, and says nothing of anyone's page.
export function work_places(items: readonly WorkedItem[], joined: Joined): WorkPlaces {
  const first = new Map<string, string>()
  const last = new Map<string, string>()
  const by_page = new Map<string, string>()
  const ordered = [...items].sort((a, b) => a.created_at_ms - b.created_at_ms)

  for (const item of ordered) {
    const page = page_worked(item)
    const chat = page === null ? null : chat_of(joined, item.claim, item.text)

    if (page === null || chat === null) continue

    if (!first.has(chat)) first.set(chat, item.page ?? page)

    last.set(chat, page)
    by_page.set(page, chat)
  }

  assert(first.size === last.size, 'a chat that worked somewhere has a first and a last page')
  assert(by_page.size <= ordered.length, 'a page is told of by a request')
  return { first, last, by_page }
}

// The page a chat turns the canvas to, if it worked on one that is still the board's.
export function chat_page(
  places: WorkPlaces,
  chat: string,
  pages: ReadonlySet<string>,
): string | null {
  assert(chat.length > 0, 'a chat is named')
  const page = places.last.get(chat) ?? null
  assert(page === null || places.first.has(chat), 'a chat with a last page has a first')
  return page !== null && pages.has(page) ? page : null
}

// The chat a page turned to by hand switches to: the one that worked there last, or none, and
// the chat stays as it is.
export function page_chat(places: WorkPlaces, page: string): string | null {
  assert(page.length > 0, 'a page is named')
  const chat = places.by_page.get(page) ?? null
  assert(chat === null || places.last.has(chat), 'a page’s chat worked somewhere')
  return chat
}
