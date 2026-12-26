// A browser with pages in it, as a person has it in their hands: its size, which page is on the
// screen, and what the browser keeps and allows.

import type { Job } from '../outside/clock'
import type { Browser, BrowserKind } from '../world/browser'
import type { World } from '../world/world'
import type { Databases } from './database'
import { prng_named } from '../outside/chance'
import { faults_share } from './finger'
import { Microphone } from './microphone'
import type { PagePack } from './pack_page'
import type { Page } from './page'
import type { Screens } from './screens'
import { SiteWorker } from './site_worker'
import { kept_make } from './storage'
import { Tab } from './tab'

type Size = { width: number; height: number }
const sizes: Record<BrowserKind, Size> = {
  ipad: { width: 820, height: 1180 },
  phone: { width: 393, height: 852 },
  mac: { width: 1440, height: 900 },
}

// A page on a lit screen asks after everything each second, which costs.
const dark_touch_ms = 90_000
const dark_mac_ms = 2 * 60_000
// How many people ask their device for less motion.
const still_chance = 0.2

export type Allowed = 'granted' | 'denied' | 'prompt'

export class Device {
  readonly world: World
  readonly pack: PagePack
  readonly tabs: Tab[] = []
  readonly local
  size: Size
  // The tab on the screen, and whether the screen shows the browser at all.
  shown: Tab | null = null
  awake = true
  online = true
  // The page that is told it is hidden as it closes.
  leaving: Page | null = null
  // Scripts the browser has already, by address: their names change with what is in them.
  readonly scripts = new Set<string>()
  clipboard = ''
  // How often a page of it kept something there.
  kept_count = 0
  readonly microphone: Microphone
  microphone_allowed: Allowed = 'prompt'
  notifications: Allowed = 'prompt'

  readonly databases: Databases = new Map()
  // What the site runs in this browser between its pages and the network.
  readonly site_worker: SiteWorker

  // Whether somebody's hand is at it: there is one mouse, and one person at a time.
  hand = false

  // Whether the person asked for less motion, and how they answer when a page asks them.
  readonly still: boolean
  agrees = true
  // How often it tells of a touch otherwise than it should.
  readonly faults_share: number

  // When somebody last pressed or wrote on any of its pages.
  touched_ms = Number.NEGATIVE_INFINITY
  // When it was last touched. Left alone, its screen goes dark by itself.
  private used_ms = 0
  private dark_job: Job | null = null

  constructor(readonly screens: Screens, readonly browser: Browser) {
    this.world = screens.world
    this.pack = screens.pack
    this.local = kept_make(browser.storage)
    this.size = sizes[browser.kind]
    const chance = prng_named(this.world.seed, `motion on ${browser.computer.host.name}`)
    this.still = chance.chance(still_chance)
    const records = prng_named(this.world.seed, `recordings on ${this.name}`)
    this.microphone = new Microphone(() => this.world.clock.elapsed_ms(),
      records.chance(this.touch ? 0.5 : 0.75) ? 'webm' : 'mp4')
    this.site_worker = new SiteWorker(this)
    this.faults_share = faults_share(prng_named(this.world.seed, `touches on ${this.name}`))
  }

  used(): void {
    this.used_ms = this.world.clock.elapsed_ms()
    if (!this.awake) this.awake_set(true)
    if (this.dark_job === null) this.dark_plan()
  }

  private dark_plan(): void {
    const dark_ms = this.used_ms + (this.touch ? dark_touch_ms : dark_mac_ms)
    const wait_ms = Math.max(0, dark_ms - this.world.clock.elapsed_ms())
    this.dark_job = this.world.clock.after(wait_ms, null, () => {
      this.dark_job = null
      // Whoever has it in their hand looks at it, and keeps it alight.
      if (this.hand) this.used_ms = this.world.clock.elapsed_ms()
      if (this.used_ms + (this.touch ? dark_touch_ms : dark_mac_ms) >
        this.world.clock.elapsed_ms()) return this.dark_plan()
      void (this.screens.on_left?.(this) ?? Promise.resolve()).then(() => this.awake_set(false))
    })
  }

  // Asleep with its whole system, as a run has it now and then.
  get asleep(): boolean {
    return this.browser.computer.asleep_until_ms > this.world.clock.elapsed_ms()
  }

  get name(): string {
    return this.browser.computer.host.name
  }

  get touch(): boolean {
    return this.browser.kind !== 'mac'
  }

  // As browsers have it: a page that came over plain http from another computer is given no
  // microphone, clipboard, worker or key.
  get secure(): boolean {
    const { protocol, hostname } = new URL(this.browser.origin)
    return protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1'
  }

  get pages(): Page[] {
    return this.tabs.flatMap(({ page }) => page === null || page.program.gone ? [] : [page])
  }

  shows(page: Page): boolean {
    return this.awake && this.shown === page.tab && this.leaving !== page
  }

  tab_open(path: string): Tab {
    const tab = new Tab(this)
    this.tabs.push(tab)
    this.used()
    this.change(() => (this.shown = tab))
    tab.open(path)
    return tab
  }

  tab_show(tab: Tab): void {
    this.change(() => (this.shown = tab))
  }

  tab_close(tab: Tab): void {
    tab.close()
    this.tab_drop(tab)
  }

  // Its browser ended with the page in it, and tells it nothing.
  tab_drop(tab: Tab): void {
    this.tabs.splice(this.tabs.indexOf(tab), 1)
    if (this.shown === tab) this.change(() => (this.shown = this.tabs.at(-1) ?? null))
  }

  // Another app in front, or the screen off.
  awake_set(awake: boolean): void {
    this.change(() => (this.awake = awake))
  }

  // Changes what is on the screen, and tells each page that came or went.
  private change(run: () => void): void {
    const before = new Set(this.pages.filter((page) => this.shows(page)))
    run()
    for (const page of this.pages) {
      const shown = this.shows(page)
      if (shown === before.has(page)) continue
      if (shown) page.shown()
      else page.hidden()
      const { window } = page
      page.enter(() => {
        window.document.dispatchEvent(new window.Event('visibilitychange', { bubbles: true }))
        window.dispatchEvent(new window.Event(shown ? 'focus' : 'blur'))
      })
    }
  }

  // Turned in the hand, or a window drawn larger.
  size_set(size: Size): void {
    this.size = size
    for (const page of this.pages) {
      const { window } = page
      page.enter(() => {
        window.dispatchEvent(new window.Event('resize'))
        window.visualViewport.dispatchEvent(new window.Event('resize'))
        window.__layout.changed()
      })
    }
  }

  // A change of what is kept, told to the browser's other pages.
  stored(by: Page, key: string | null, was: string | null, is: string | null): void {
    this.kept_count += 1
    if (key !== null && is !== null) by.kept.add(key)
    if (key !== null && is !== null) this.screens.on_kept?.(this, key, is)
    for (const page of this.pages) {
      if (page === by) continue
      const { window } = page
      page.enter(() => window.dispatchEvent(Object.assign(new window.Event('storage'), {
        key, oldValue: was, newValue: is, url: by.entry.url, storageArea: window.localStorage,
      })))
    }
  }

  online_set(online: boolean): void {
    if (this.online === online) return
    this.online = online
    for (const page of this.pages) {
      const { window } = page
      page.enter(() => window.dispatchEvent(new window.Event(online ? 'online' : 'offline')))
    }
  }
}
