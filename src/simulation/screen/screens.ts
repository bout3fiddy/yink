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
  on_said: ((page: Page, how: string, words: string) => void) | null = null

  on_asked: ((page: Page, request: Request) =>
    Promise<((status: number, answer?: Response) => void) | null> | null) | null = null

  on_socket: ((page: Page, path: string, socket: WebSocket, cut: () => void) => void) | null = null

  on_act: ((page: Page, on: Element | null) => void) | null = null

  on_left: ((device: Device) => Promise<void>) | null = null
  on_kept: ((device: Device, name: string, text: string) => void) | null = null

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
