import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { kept_refuse, refusal_reload_begin } from './kept'
import { page_held } from './page_hold'
import { signal_within } from './signal_within'

const keep_after_ms = 3000
const reloaded_kept = 'yink.page.reloaded'
const reload_every_ms = 30_000
export const away_ms_min = 30_000
const look_every_ms = 20_000
const held_look_ms = 500
export const watch_every_ms = 2 * 60_000
const plain_look_timeout_ms = 15_000

export type PageTold = 'newer' | 'refused'

export function page_turn(
  told: PageTold, touched: boolean, reloaded_ms: number | null, now_ms: number,
): 'forget' | 'reload' | 'stay' {
  if (told === 'refused') return 'forget'
  const since_ms = reloaded_ms === null ? null : now_ms - reloaded_ms
  const just_reloaded = since_ms !== null && since_ms >= 0 && since_ms < reload_every_ms
  return touched || just_reloaded ? 'stay' : 'reload'
}

const word_input_types = ['text', 'search', 'url', 'tel', 'email', 'password']
const wall_away = (wall_ms: number): boolean => wall_ms < 0 || wall_ms >= away_ms_min

function words_open(): boolean {
  const at = document.activeElement
  if (typeof HTMLTextAreaElement !== 'undefined' && at instanceof HTMLTextAreaElement) {
    return at.value !== ''
  }
  if (typeof HTMLInputElement !== 'undefined' && at instanceof HTMLInputElement) {
    return word_input_types.includes(at.type) && at.value !== ''
  }
  return typeof HTMLElement !== 'undefined' && at instanceof HTMLElement &&
    at.isContentEditable && at.textContent !== ''
}

const page_busy = () => page_held() || words_open()

let look: () => void = () => undefined

export const kept_look = (): void => look()

export type Offer = 'none' | 'ready' | 'saving' | 'loading'
let offer: Offer = 'none'
let take: () => void = () => undefined
let renew: () => Promise<void> = async () => page_reload()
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

export const offer_take = (): void => take()

export const page_renew = (): Promise<void> => renew()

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

const line_lost = () =>
  ['meeting', 'unmet', 'blocked'].includes(document.documentElement.dataset.boardLine ?? '')

type Stand = { touched: boolean; newer: boolean; pressed: boolean; waiting: number }

function page_reload(): void {
  reloaded_write(Date.now())
  window.location.reload()
}

let free_waiting = false

export function reload_when_free(): void {
  if (free_waiting) return
  const check = (): void => {
    if (page_busy()) {
      window.setTimeout(check, held_look_ms)
      return
    }
    free_waiting = false
    page_reload()
  }
  free_waiting = true
  check()
}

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
  if (offer === 'loading' || (!page.newer && offer !== 'saving')) return
  window.clearTimeout(page.waiting)
  page.pressed = offer !== 'saving'
  if (page.pressed) saved_then_reload(page)
  else offer_set(page.newer ? 'ready' : 'none')
}

async function renew_pressed(page: Stand, looked: () => Promise<void>): Promise<void> {
  if (page.pressed) return
  window.clearTimeout(page.waiting)
  page.pressed = true
  await looked()
  saved_then_reload(page)
}

function newest_kept(
  worker: ServiceWorker | null, shown: string | null, code: string | null,
): Promise<void> {
  if (worker === null) return Promise.resolve()
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel()
    const end = () => {
      window.clearTimeout(late)
      port1.close()
      done()
    }
    const late = window.setTimeout(end, plain_look_timeout_ms)
    port1.onmessage = end
    worker.postMessage(
      {
        board_shown: shown ?? '',
        board_look: true,
        ...(code === null ? {} : { board_keep: { code } }),
      },
      [port2],
    )
  })
}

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
  const code = query.get('device')
  renew = () => renew_pressed(page, () => newest_kept(carrier?.controller ?? null, shown, code))
  if (shown !== null) carrier?.controller?.postMessage({ board_shown: shown })

  looked_ms = Date.now()
  let waiting = 0
  look = () => {
    if (shown === null) return
    window.clearTimeout(waiting)
    const now_ms = Date.now()
    const since_ms = now_ms - looked_ms
    const early_ms = since_ms < 0 ? 0 : Math.min(look_every_ms - since_ms, look_every_ms)
    if (early_ms > 0) {
      waiting = window.setTimeout(() => line_lost() || look(), early_ms)
      return
    }
    looked_ms = now_ms
    if (carrier) {
      carrier.controller?.postMessage({
        board_shown: shown,
        board_look: true,
        ...(code === null ? {} : { board_keep: { code } }),
      })
    } else {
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
      || (page_busy() && wall_away(Date.now() - left_wall_ms)))) page.touched = false
    look()
    if (page.newer) turn_to(page, 'newer')
  })
  if (carrier === null) return

  window.addEventListener('board-line', (event) => {
    if ((event as CustomEvent<{ at: string }>).detail.at === 'open') look()
  })

  window.setTimeout(() => {
    void carrier.ready.then((ready) => ready.active?.postMessage({ board_keep: { code } }))
  }, keep_after_ms)
}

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
  }
}
