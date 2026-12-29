import { assert } from './assert'
import { chat_of, type Joined, type Who } from './board_news'

export type WorkedItem = {
  readonly claim?: Who
  readonly text: string | null
  readonly created_at_ms: number
  readonly page?: string
  readonly canvas_page?: string
}

export type WorkPlaces = {
  readonly first: ReadonlyMap<string, string>
  readonly last: ReadonlyMap<string, string>

  readonly by_page: ReadonlyMap<string, string>
}

function page_worked(item: WorkedItem): string | null {
  const page = item.canvas_page ?? item.page ?? null
  assert(page === null || page.length > 0, 'a page worked on is named')
  assert(Number.isFinite(item.created_at_ms), 'a request was sent at a time')
  return page
}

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

export function page_chat(places: WorkPlaces, page: string): string | null {
  assert(page.length > 0, 'a page is named')
  const chat = places.by_page.get(page) ?? null
  assert(chat === null || places.last.has(chat), 'a page’s chat worked somewhere')
  return chat
}
