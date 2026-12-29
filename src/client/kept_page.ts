// The page's side of the app kept on this device (public/sw.js): it asks to be kept, gives its
// place to a newer build while nobody has touched it, and empties the device when the computer
// turns it away. A page stays open for days, so it asks after a newer build whenever it is come
// back to, and each time it finds its computer again. One a hand keeps is offered the newer build
// instead (newer_page.tsx): Update, which the person presses. formal/KeptPage.tla has the rules.

import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { kept_refuse, refusal_reload_begin } from './kept'
import { page_held } from './page_hold'
import { signal_within } from './signal_within'

// Long enough after opening that keeping the app takes nothing from showing it.
const keep_after_ms = 3000
const reloaded_kept = 'yink.page.reloaded'
// A page that reloads for a newer build reloads once in this long, whatever it is told.
const reload_every_ms = 30_000
// Away for less than this, a person is still in the middle of what they were doing.
export const away_ms_min = 30_000
// How often a page asks after a newer build at most, and looks whether what held it is done.
const look_every_ms = 20_000
const held_look_ms = 500
// A page on screen asks this often, for a computer that changed with no line lost to tell of it.
export const watch_every_ms = 2 * 60_000
const plain_look_timeout_ms = 15_000

export type PageTold = 'newer' | 'refused'

// What the page does with the worker's word. `touched`: a hand was laid on this page since it
// was opened or come back to, which may be drawing, speaking or halfway through a word: it stays
// until it is opened again, or come back to.
export function page_turn(
  told: PageTold, touched: boolean, reloaded_ms: number | null, now_ms: number,
): 'forget' | 'reload' | 'stay' {
  if (told === 'refused') return 'forget'
  const since_ms = reloaded_ms === null ? null : now_ms - reloaded_ms
  const just_reloaded = since_ms !== null && since_ms >= 0 && since_ms < reload_every_ms
  return touched || just_reloaded ? 'stay' : 'reload'
}

// Words half typed in a field are the person's, whether or not the field keeps them.
function words_open(): boolean {
  const at = document.activeElement
  if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) return at.value !== ''
  return at instanceof HTMLElement && at.isContentEditable && at.textContent !== ''
}

const page_busy = () => page_held() || words_open()

let look: () => void = () => undefined

// Asks after a newer build now, for a page that has met something it cannot show.
export const kept_look = (): void => look()

// What the page offers the person: nothing; a newer build, which it does not take by itself while
// they are using it; pressed, the wait for what would be lost to reach the computer, which a
// second press calls off; and the newer page on its way.
export type Offer = 'none' | 'ready' | 'saving' | 'loading'
let offer: Offer = 'none'
let take: () => void = () => undefined
const offer_ears = new Set<() => void>()

function offer_set(next: Offer): void {
  if (offer === next) return
  offer = next
  for (const ear of offer_ears) ear()
}

function offer_listen(ear: () => void): () => void {
  offer_ears.add(ear)
  assert(offer_ears.size <= 64, 'few parts of a page show the offer')
  return () => void offer_ears.delete(ear)
}

const offer_now = (): Offer => offer
export const use_offer = (): Offer => useSyncExternalStore(offer_listen, offer_now, offer_now)

// Update, pressed.
export const offer_take = (): void => take()

// Asks every so often while the page is on screen, as long as something shows what it finds. The
// time runs from the last asking, not from the start of a watch: each change of screen starts one.
let looked_ms = 0
let watching = 0
export function kept_watch(): () => void {
  watching += 1
  const due = () => {
    if (document.visibilityState !== 'visible' || line_lost()) return
    const since_ms = Date.now() - looked_ms
    if (since_ms >= watch_every_ms || since_ms < 0) look()
  }
  due()
  const timer = window.setInterval(due, look_every_ms)
  return () => {
    watching -= 1
    window.clearInterval(timer)
  }
}

// A handshake server may turn a page away while its computer is not there to speak for it.
const line_lost = () =>
  ['meeting', 'unmet', 'blocked'].includes(document.documentElement.dataset.boardLine ?? '')

// How this page stands: whether a hand is on it, whether the computer has a newer one, and
// whether Update was pressed.
type Stand = { touched: boolean; newer: boolean; pressed: boolean; waiting: number }

function page_reload(): void {
  reloaded_write(Date.now())
  window.location.reload()
}

let free_waiting = false

// Loads the newer build once the page holds nothing the computer has not got.
export function reload_when_free(): void {
  if (free_waiting) return
  const check = (): void => {
    if (page_held()) {
      window.setTimeout(check, held_look_ms)
      return
    }
    free_waiting = false
    page_reload()
  }
  free_waiting = true
  check()
}

// Pressed, only what would be lost is waited for: words half typed are kept by their field.
function saved_then_reload(page: Stand): void {
  if (page_held()) {
    offer_set('saving')
    page.waiting = window.setTimeout(() => saved_then_reload(page), held_look_ms)
    return
  }
  offer_set('loading')
  page_reload()
}

function update_pressed(page: Stand): void {
  if (!page.newer || offer === 'loading') return
  window.clearTimeout(page.waiting)
  page.pressed = offer !== 'saving'
  if (page.pressed) saved_then_reload(page)
  else offer_set('ready')
}

// A page nobody has touched that would still lose something waits for that to be done.
function turn_to(page: Stand, told: PageTold): void {
  if (page.pressed && told === 'newer') return
  window.clearTimeout(page.waiting)
  const busy = page_busy()
  const turn = page_turn(told, page.touched || busy, reloaded_read(), Date.now())
  if (turn === 'stay') {
    if (!busy || page.touched) return offer_set('ready')
    page.waiting = window.setTimeout(() => turn_to(page, told), held_look_ms)
    return
  }
  if (turn === 'forget') {
    kept_refuse()
    if (!refusal_reload_begin()) return
  }
  page_reload()
}

function page_hears(page: Stand, told: unknown): void {
  if (told !== 'newer' && told !== 'refused') return
  page.newer ||= told === 'newer'
  turn_to(page, told)
}

// Once, on every page. An https page has a worker to ask (roads.ts); another, as on the computer
// itself, asks for itself.
export function kept_page_install(): void {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  const carrier = window.location.protocol === 'https:' ? workers : null
  if (carrier === undefined) return

  const page: Stand = { touched: false, newer: false, pressed: false, waiting: 0 }
  let left_ms: number | null = null
  let left_wall_ms = 0
  for (const kind of ['pointerdown', 'keydown', 'input', 'wheel']) {
    window.addEventListener(kind, () => (page.touched = true), { capture: true, passive: true })
  }
  take = () => update_pressed(page)
  carrier?.addEventListener('message', (event) =>
    page_hears(page, (event.data as { board_page?: unknown } | null)?.board_page))
  carrier?.startMessages()

  const query = new URLSearchParams(window.location.search)
  if (query.has('guest')) return
  const shown = page_mark(document)
  if (shown !== null) carrier?.controller?.postMessage({ board_shown: shown })

  // Opening the page asked the computer for its own already.
  looked_ms = Date.now()
  let waiting = 0
  look = () => {
    if (shown === null) return
    window.clearTimeout(waiting)
    // Too soon after the last, it is put off and not dropped: a computer started again may have
    // changed since. A line lost by then asks when it is back. A clock put back is not too soon.
    const now_ms = Date.now()
    const since_ms = now_ms - looked_ms
    const early_ms = since_ms < 0 ? 0 : Math.min(look_every_ms - since_ms, look_every_ms)
    if (early_ms > 0) {
      waiting = window.setTimeout(() => line_lost() || look(), early_ms)
      return
    }
    looked_ms = now_ms
    if (carrier) carrier.controller?.postMessage({ board_shown: shown, board_look: true })
    else {
      void page_newest().then((mark) => {
        if (mark === 'refused') page_hears(page, 'refused')
        else if (mark !== null && mark !== shown) page_hears(page, 'newer')
      })
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      left_ms = performance.now()
      left_wall_ms = Date.now()
      return
    }
    if (left_ms !== null && (performance.now() - left_ms >= away_ms_min
      || (page_busy() && Date.now() - left_wall_ms >= away_ms_min))) page.touched = false
    look()
    if (page.newer) turn_to(page, 'newer')
  })
  if (carrier === null) return

  // A computer that was started again may run a newer build.
  window.addEventListener('board-line', (event) => {
    if ((event as CustomEvent<{ at: string }>).detail.at === 'open') look()
  })

  window.setTimeout(() => {
    // Read again: a code the computer refused has left the address by now (main_app.tsx).
    const code = new URLSearchParams(window.location.search).get('device')
    void carrier.ready.then((ready) => ready.active?.postMessage({ board_keep: { code } }))
  }, keep_after_ms)
}

// Which page the computer gives now, asked by the page itself; null when it does not say.
async function page_newest(): Promise<string | null> {
  try {
    const signal = signal_within(plain_look_timeout_ms, new AbortController().signal)
    const answer = await fetch('/', { cache: 'no-store', signal })
    if ([401, 403, 404].includes(answer.status)) return 'refused'
    if (!answer.ok || answer.redirected) return null
    return page_mark(new DOMParser().parseFromString(await answer.text(), 'text/html'))
  } catch {
    return null
  }
}

// Which page this is, as the worker makes it of the page it keeps.
function page_mark(page: Document): string | null {
  const files = page.querySelector<HTMLMetaElement>('meta[name="yink-files"]')?.content
  const generation = page.documentElement.dataset.boardGeneration ?? ''
  return files === undefined ? null : `${generation}|${files}`
}

function reloaded_read(): number | null {
  try {
    const at_ms = Number(window.sessionStorage.getItem(reloaded_kept) ?? 'NaN')
    return Number.isFinite(at_ms) ? at_ms : null
  } catch {
    return null
  }
}

function reloaded_write(now_ms: number): void {
  try {
    window.sessionStorage.setItem(reloaded_kept, String(now_ms))
  } catch {
    // Storage refused: the worker tells of a newer build once for each build all the same.
  }
}
