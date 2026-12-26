// All devices of a run that have pages open, and what every page needs that is made once: Yink's
// packed page and the document it is drawn in.

import type { Browser } from '../world/browser'
import type { World } from '../world/world'
import { Device } from './device'
import type { DomModule } from './dom'
import type { PagePack } from './pack_page'
import type { Page } from './page'
import type { Miss } from './taps'

export class Screens {
  readonly devices = new Map<Browser, Device>()
  readonly pack: PagePack
  readonly dom: DomModule
  pages_count = 0
  // Told of each error or warning a page writes.
  on_said: ((page: Page, how: string, words: string) => void) | null = null

  // Told of each request a page makes. What it gives back is told how it was answered.
  on_asked: ((page: Page, request: Request) =>
    Promise<((status: number, answer?: Response) => void) | null> | null) | null = null

  // Told of each live connection a page asks for. It breaks once what this gives is called.
  on_socket: ((page: Page, path: string, socket: WebSocket, cut: () => void) => void) | null = null

  // Told right before a press on a page, and before the key that ends a line.
  on_act: ((page: Page, on: Element | null) => void) | null = null

  // Told as a person leaves a device for good, before its screen goes dark.
  on_left: ((device: Device) => Promise<void>) | null = null
  // Told of what a page keeps in its browser for good.
  on_kept: ((device: Device, name: string, text: string) => void) | null = null

  // A press that did not count as often as it had to.
  on_miss: ((page: Page, miss: Miss) => void) | null = null

  constructor(readonly world: World) {
    this.pack = world.packs.page
    this.dom = this.pack.dom
  }

  device(browser: Browser): Device {
    let device = this.devices.get(browser)
    if (device === undefined) this.devices.set(browser, device = new Device(this, browser))
    return device
  }

  get pages(): Page[] {
    return [...this.devices.values()].flatMap(({ pages }) => pages)
  }
}

const known = new WeakMap<World, Screens>()

export function screens_of(world: World): Screens {
  let screens = known.get(world)
  if (screens === undefined) known.set(world, screens = new Screens(world))
  return screens
}
