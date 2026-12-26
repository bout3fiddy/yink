// What a page asks of the browser and the device it runs on.

import { container_make } from './container'
import type { PageWindow } from './dom'
import type { Page } from './page'
import { microphone_make } from './microphone'

export function navigator_make(page: Page, window: PageWindow): Record<string, unknown> {
  const { device } = page
  const { userAgent, maxTouchPoints } = window.navigator
  const refused = () => new DOMException('The request is not allowed.', 'NotAllowedError')
  const wait = () =>
    new Promise<void>((done) => void page.program.timer(() => done(), 1, false, []))
  const only_secure = !device.secure ? {} : {
    clipboard: {
      writeText: async (text: string) => {
        await wait()
        device.clipboard = String(text)
      },
      write: async () => wait(),
      readText: async () => {
        await wait()
        return device.clipboard
      },
      read: async () => {
        await wait()
        throw refused()
      },
    },
    mediaDevices: microphone_make(page, window),
    serviceWorker: container_make(page, window),
    storage: { persist: async () => false, persisted: async () => false },
  }
  return {
    userAgent, maxTouchPoints, language: 'en-GB', languages: ['en-GB', 'en'], vendor: 'Apple',
    platform: device.browser.kind === 'phone' ? 'iPhone' : 'MacIntel', cookieEnabled: true,
    hardwareConcurrency: 4, webdriver: false, appVersion: userAgent.slice(8),
    get onLine() { return device.online },
    permissions: {
      query: async ({ name }: { name: string }) => {
        await wait()
        const state = name === 'microphone' ? device.microphone_allowed : 'prompt'
        return Object.assign(new window.EventTarget(), { state, onchange: null })
      },
    },
    sendBeacon: (url: string, body: BodyInit) => {
      void (window.fetch as unknown as typeof fetch)(url, { method: 'POST', body, keepalive: true })
        .catch(() => {})
      return true
    },
    ...only_secure,
  }
}
