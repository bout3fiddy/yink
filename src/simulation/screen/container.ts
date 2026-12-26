// What a page has of the program its site runs beside it (`navigator.serviceWorker`).

import type { PageWindow } from './dom'
import type { Page } from './page'
import type { Port } from './ports'

// How the browser tells the page of it.
export type Container = {
  // Another one stands beside the page now, or the first.
  readonly changed: () => void
  readonly told: (data: unknown, ports?: readonly Port[]) => void
}

export function container_make(page: Page, window: PageWindow): object {
  const { site_worker, browser: { origin } } = page.device
  const container = new window.EventTarget()
  const worker = {
    state: 'activated', scriptURL: `${origin}/sw.js`,
    postMessage: (data: unknown) => site_worker.hears(page, data),
  }
  const registration = {
    scope: `${origin}/`, installing: null, waiting: null,
    get active() { return site_worker.active ? worker : null },
    update: async () => site_worker.register().then(() => registration),
  }
  const say = (name: string, more: object) => page.enter(() =>
    container.dispatchEvent(Object.assign(new window.Event(name), more)))
  // Words that come before the page is there wait for it.
  let waiting: (() => void)[] | null = []
  const start = () => {
    const all = waiting ?? []
    waiting = null
    for (const run of all) run()
  }
  window.document.addEventListener('DOMContentLoaded', start, { once: true })
  page.container = {
    changed: () => say('controllerchange', {}),
    told: (data, ports = []) => {
      const copy = structuredClone(data)
      for (const port of ports) port.handed_to(page.program)
      const run = () => say('message', { data: copy, ports, source: worker, origin })
      if (waiting === null) run()
      else waiting.push(run)
    },
  }
  return Object.defineProperties(container, Object.getOwnPropertyDescriptors({
    get controller() { return site_worker.controls(page) ? worker : null },
    ready: site_worker.ready.then(() => registration),
    register: async () => site_worker.register().then(() => registration),
    getRegistration: async () => site_worker.active ? registration : undefined,
    startMessages: start,
  }))
}
