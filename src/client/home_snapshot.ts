// Home as it last looked on this device, kept as its markup. The page puts it up before any of the
// app's script has run (index.html), so the first picture on the screen is Home. The
// app then draws the same Home from the same kept answers (kept.ts) in its place, and
// brings it up to date. The markup is our own, which React escaped, and it stays on this
// device.

import { place_named } from './home_place'
import { kept_json, kept_listen, kept_read, kept_write } from './kept'

export const snapshot_name = 'home'
const soon_ms = 600
// Upright and on its side.
const looks_max = 2

// `width` and `styles`: a Home drawn for another width, or by a build with other styles, is
// not the one this page would draw.
export type Look = { readonly width: number; readonly styles: string; readonly html: string }

export function looks_parse(text: string): Look[] | null {
  const value = kept_json(text)
  if (!Array.isArray(value) || value.length > looks_max) return null

  const valid = value.every(
    (one) =>
      typeof one?.width === 'number' &&
      typeof one.styles === 'string' &&
      typeof one.html === 'string',
  )
  return valid ? (value as Look[]) : null
}

export function looks_with(looks: readonly Look[], look: Look): Look[] {
  return [look, ...looks.filter((one) => one.width !== look.width)].slice(0, looks_max)
}

// The stylesheets of the build, as index.html reads them: their names hold their digests.
export function styles_named(page: Document): string {
  const links = page.querySelectorAll<HTMLLinkElement>('link[data-app]')
  return [...links].map((link) => link.getAttribute('href')).join(' ')
}

// Home with nothing open over it, as it opens.
function home_plain(root: HTMLElement): boolean {
  if (window.location.pathname !== '/') return false
  if (place_named(window.location.search) !== 'home') return false
  if (root.querySelector('main.home .lines') === null) return false

  return document.querySelector('dialog[open], .bottom-sheet, .rail-scrim, .drawer') === null
}

function snapshot_take(): void {
  const root = document.getElementById('root')
  const styles = styles_named(document)
  if (root === null || styles === '' || !home_plain(root)) return

  const looks = kept_read(snapshot_name, looks_parse) ?? []
  const look = { width: window.innerWidth, styles, html: root.innerHTML }
  if (looks[0]?.width === look.width && looks[0].html === look.html && looks[0].styles === styles) {
    return
  }
  kept_write(snapshot_name, JSON.stringify(looks_with(looks, look)))
}

// Keeps Home a moment after it last changed, and as the page is left. Returns how to stop.
export function home_snapshot_install(): () => void {
  const root = document.getElementById('root')
  if (root === null) return () => undefined

  let timer: number | null = null
  let stopped = false
  const take = () => {
    if (stopped) return
    snapshot_take()
  }
  const later = () => {
    if (stopped) return
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(take, soon_ms)
  }
  const watch = new MutationObserver(later)
  watch.observe(root, { childList: true, subtree: true, characterData: true, attributes: true })
  const left = () => document.visibilityState === 'hidden' && take()
  document.addEventListener('visibilitychange', left)
  const stop = () => {
    stopped = true
    watch.disconnect()
    document.removeEventListener('visibilitychange', left)
    if (timer !== null) window.clearTimeout(timer)
  }
  const unlisten = kept_listen(stop)
  later()
  return () => {
    unlisten()
    stop()
  }
}
