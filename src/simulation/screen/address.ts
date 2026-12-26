// Where a page is, and the pages before and after it in its tab. Going elsewhere is the tab's
// work; what changes only the address is done here, as a browser does it.

import type { Page } from './page'

export type Entry = {
  url: string
  state: unknown
  // Entries of one page: going between them loads nothing.
  readonly page: number
}

export type HowGone = 'new' | 'replace' | 'reload' | 'back'

// As a link or `window.open` does it: in this tab, or in one of its own.
export function link_open(page: Page, to: string, target: string): void {
  const { href, origin, pathname, search, hash } = new URL(to, page.entry.url)
  if (target === '_self') return page.go(href, 'new')
  page.opened_count += 1
  page.world.note(`a page opens another: ${href.slice(0, 80)}`)
  if (origin === page.device.browser.origin && /^https?:/.test(href)) {
    page.device.tab_open(pathname + search + hash)
  }
}

export function location_make(page: Page) {
  const read = () => new URL(page.entry.url)
  const go = (to: string, how: HowGone) => page.go(new URL(to, page.entry.url).href, how)
  const changed = (name: 'pathname' | 'search' | 'hash', value: string) => {
    const url = read()
    url[name] = value
    if (url.href !== page.entry.url) page.go(url.href, 'new')
  }
  return {
    get href() { return page.entry.url },
    set href(to: string) { go(String(to), 'new') },
    get origin() { return read().origin },
    get protocol() { return read().protocol },
    get host() { return read().host },
    get hostname() { return read().hostname },
    get port() { return read().port },
    get pathname() { return read().pathname },
    set pathname(to: string) { changed('pathname', to) },
    get search() { return read().search },
    set search(to: string) { changed('search', to) },
    get hash() { return read().hash },
    set hash(to: string) { changed('hash', to) },
    assign: (to: string | URL) => go(String(to), 'new'),
    replace: (to: string | URL) => go(String(to), 'replace'),
    reload: () => page.go(page.entry.url, 'reload'),
    toString: () => page.entry.url,
  }
}

export function history_make(page: Page) {
  const written = (how: 'push' | 'replace') =>
    (state: unknown, _title: string, to?: string | URL | null) => {
      const url = to === undefined || to === null ? page.entry.url
        : new URL(String(to), page.entry.url).href
      if (new URL(url).origin !== new URL(page.entry.url).origin) {
        throw new DOMException('A page keeps to its own address.', 'SecurityError')
      }
      page.tab.entry_write(page, { url, state: structuredClone(state ?? null) }, how)
    }
  return {
    get length() { return page.tab.entries.length },
    get state() { return page.entry.state },
    scrollRestoration: 'auto',
    pushState: written('push'),
    replaceState: written('replace'),
    back: () => page.tab.move(-1),
    forward: () => page.tab.move(1),
    go: (by = 0) => by === 0 ? page.go(page.entry.url, 'reload') : page.tab.move(by),
  }
}
