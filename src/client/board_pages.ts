import { assert } from '../shared/assert'
import { page_name_clean, page_name_numbered } from '../shared/page_name'

export type PageLike = {
  readonly id: string
  readonly index: string
  readonly name?: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export type PageListed = {
  readonly id: string
  readonly number: number

  readonly name: string | null
  readonly started_ms: number | null
}

export const page_title = (page: PageListed) => page.name ?? `Page ${page.number}`

export const page_key = (session: string) => `tldraw-sync.page.${session}`

export function pages_listed(pages: readonly PageLike[], board_started_ms: number | null) {
  const sorted = [...pages].sort((a, b) =>
    a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : 1,
  )
  return sorted.map((page, n): PageListed => {
    const started = page.meta?.['started_ms']
    const own = typeof started === 'number' && Number.isFinite(started) ? started : null
    const name = page_name_clean(page.name ?? '') ?? ''
    return {
      id: page.id,
      number: n + 1,
      name: name === '' || page_name_numbered(name) ? null : name,
      started_ms: own ?? (n === 0 ? board_started_ms : null),
    }
  })
}

export function page_opening(listed: readonly PageListed[], kept: string | null): string {
  assert(listed.length > 0, 'a board always has a page')
  return listed.some((page) => page.id === kept) ? kept! : listed.at(-1)!.id
}

export function page_beside(listed: readonly PageListed[], gone: string): string | null {
  const at = listed.findIndex((page) => page.id === gone)

  if (at < 0 || listed.length < 2) return null

  return (listed[at - 1] ?? listed[at + 1])!.id
}

const day_ms = 24 * 60 * 60 * 1000

function day_start(ms: number) {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

export function page_day(started_ms: number | null, now_ms: number, long = false): string | null {
  if (started_ms === null) return null

  const days = Math.round((day_start(now_ms) - day_start(started_ms)) / day_ms)

  if (days === 0) return 'Today'

  if (days === 1) return 'Yesterday'

  const date = new Date(started_ms)

  if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: 'long' })

  const year = new Date(now_ms).getFullYear() === date.getFullYear() ? undefined : 'numeric'
  return date.toLocaleDateString(undefined, {
    weekday: long ? 'long' : undefined,
    day: 'numeric',
    month: 'short',
    year,
  })
}

export function kept_page(
  storage: () => Pick<Storage, 'getItem'> | null,
  session: string,
): string | null {
  try {
    return storage()?.getItem(page_key(session)) ?? null
  } catch {
    return null
  }
}
