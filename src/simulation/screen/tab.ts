// One tab: the page in it, those before and after it, and what the browser keeps for it alone.

import { assert } from '../../shared/assert'
import type { World } from '../world/world'
import type { Entry, HowGone } from './address'
import type { Device } from './device'
import { Page } from './page'
import { kept_make } from './storage'

const entries_max = 50

export class Tab {
  readonly world: World
  readonly session = kept_make()
  readonly entries: Entry[] = []
  at = -1
  page: Page | null = null
  // The browser's own words when it could not load what was asked for.
  unloaded: string | null = null
  // Counts what was asked to load: only the last counts.
  private loads = 0
  loading = false
  // When the last of it came.
  loaded_ms = 0
  private pages = 0

  constructor(readonly device: Device) {
    this.world = device.world
  }

  open(path: string): void {
    this.go(new URL(path, this.device.browser.origin).href, 'new', null)
  }

  // As `location`, a link or the person does it. Only another place on the page loads nothing.
  go(url: string, how: HowGone, from: Page | null): void {
    const here = from !== null && from === this.page ? from.entry : null
    const bare = (one: string) => one.replace(/#.*/, '')
    if (here !== null && how !== 'reload' && url.includes('#') && bare(url) === bare(here.url)) {
      if (url === here.url) return
      const was = here.url
      this.entry_write(from!, { url, state: null }, how === 'replace' ? 'replace' : 'push')
      this.hash_told(from!, was)
      return
    }
    if (new URL(url).origin !== this.device.browser.origin) {
      this.world.note(`a page goes elsewhere: ${url.slice(0, 80)}`)
      return
    }
    this.load(url, how)
  }

  private hash_told(page: Page, was: string): void {
    const { window } = page
    page.enter(() => window.dispatchEvent(
      Object.assign(new window.Event('hashchange'), { oldURL: was, newURL: page.entry.url }),
    ))
  }

  // By the person, who may tell the browser to use nothing it keeps.
  reload(past_kept = false): void {
    const entry = this.entries[this.at]
    if (entry !== undefined) this.load(entry.url, 'reload', this.at, past_kept)
  }

  private load(url: string, how: HowGone, at = this.at, past_kept = false): void {
    const load = ++this.loads
    this.loading = true
    const { browser, site_worker } = this.device
    const { pathname, search } = new URL(url)
    const controlled = site_worker.active && !past_kept
    const about = { mode: 'navigate', destination: 'document', client: '' } as const
    const by = controlled ? (request: Request) => site_worker.answer(request, about) : null
    void browser.open(pathname + search, by).then((answer) => {
      if (load !== this.loads || browser.program.gone) return
      this.loading = false
      this.world.clock.after(0, browser.program, () =>
        this.loaded(url, how, at, answer, controlled))
    })
  }

  private loaded(
    url: string,
    how: HowGone,
    at: number,
    answer: { status: number; text: string; error: string | null },
    controlled: boolean,
  ): void {
    this.loaded_ms = this.world.clock.elapsed_ms()
    const { state = null } = how === 'reload' || how === 'back' ? this.entries[at] ?? {} : {}
    const entry: Entry = { url, state, page: ++this.pages }
    if (this.page !== null) this.page.close(true)
    this.page = null
    if (how === 'new') {
      this.entries.splice(this.at + 1)
      this.entries.push(entry)
      if (this.entries.length > entries_max) this.entries.shift()
      this.at = this.entries.length - 1
    } else {
      this.at = Math.max(0, at)
      this.entries[this.at] = entry
    }
    this.unloaded = answer.status === 0 ? answer.error ?? 'no answer' : null
    if (this.unloaded !== null || !/<html/.test(answer.text)) {
      this.unloaded ??= `${answer.status} ${answer.text.slice(0, 200)}`
      this.world.note(`${this.device.name} loads nothing: ${this.unloaded.slice(0, 100)}`)
      return
    }
    this.page = new Page(this, entry, answer.text, controlled)
    // On a dark screen or behind another tab it is out of sight from the start.
    if (!this.device.shows(this.page)) this.page.hidden()
  }

  // What the page writes of where it is.
  entry_write(page: Page, given: { url: string; state: unknown }, how: 'push' | 'replace'): void {
    assert(page.entry !== undefined, 'a page is somewhere')
    const entry = { ...given, page: page.entry.page }
    page.entry = entry
    if (this.page !== page) return
    if (how === 'push') {
      this.entries.splice(this.at + 1)
      this.entries.push(entry)
      if (this.entries.length > entries_max) this.entries.shift()
      this.at = this.entries.length - 1
    } else this.entries[this.at] = entry
  }

  // Back and forward, by the page or by the person.
  move(by: number): void {
    this.world.clock.after(1, this.device.browser.program, () => {
      const at = this.at + by
      const entry = this.entries[at]
      if (entry === undefined) return
      const { page } = this
      if (page === null || page.entry.page !== entry.page) return this.load(entry.url, 'back', at)
      const was = page.entry.url
      this.at = at
      page.entry = entry
      const { window } = page
      page.enter(() => {
        const state = structuredClone(entry.state)
        window.dispatchEvent(Object.assign(new window.Event('popstate'), { state }))
      })
      if (was !== entry.url && was.replace(/#.*/, '') === entry.url.replace(/#.*/, '')) {
        this.hash_told(page, was)
      }
    })
  }

  // It answers nothing any more, and is closed with its tab.
  given_up(page: Page): void {
    page.close(false)
    if (this.page !== page) return
    this.page = null
    this.world.clock.after(0, null, () => {
      if (this.device.tabs.includes(this) && this.page === null) this.device.tab_close(this)
    })
  }

  close(): void {
    this.loads += 1
    this.page?.close(true)
    this.page = null
  }
}
