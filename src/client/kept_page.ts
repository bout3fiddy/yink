// The page's side of the app kept on this device (public/sw.js): it asks to be kept, gives its
// place to a newer build while nobody has touched it, and empties the device when the computer
// turns it away. A page stays open for days, so it asks after a newer build whenever it is come
// back to, and each time it finds its computer again. formal/KeptPage.tla has the rules.

import { kept_forget } from './kept'
import { page_held } from './page_hold'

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

export type PageTold = 'newer' | 'refused'

// What the page does with the worker's word. `touched`: a hand was laid on this page since it
// was opened or come back to, which may be drawing, speaking or halfway through a word: it stays
// until it is opened again, or come back to.
export function page_turn(
  told: PageTold, touched: boolean, reloaded_ms: number | null, now_ms: number,
): 'forget' | 'reload' | 'stay' {
  if (told === 'refused') return 'forget'
  const just_reloaded = reloaded_ms !== null && now_ms - reloaded_ms < reload_every_ms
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

// Once, on a page that has a worker to ask.
export function kept_page_install(): void {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (window.location.protocol !== 'https:' || workers === undefined) return

  let touched = false
  let newer = false
  let left_ms: number | null = null
  let waiting = 0
  for (const kind of ['pointerdown', 'keydown', 'input']) {
    window.addEventListener(kind, () => (touched = true), { capture: true, passive: true })
  }

  // A page nobody has touched that would still lose something waits for that to be done.
  const turn_to = (told: PageTold) => {
    window.clearTimeout(waiting)
    const busy = page_busy()
    const turn = page_turn(told, touched || busy, reloaded_read(), Date.now())
    if (turn === 'stay') {
      if (busy && !touched) waiting = window.setTimeout(() => turn_to(told), held_look_ms)
      return
    }
    if (turn === 'forget') kept_forget()
    reloaded_write(Date.now())
    window.location.reload()
  }

  workers.addEventListener('message', (event) => {
    const told = (event.data as { board_page?: unknown } | null)?.board_page
    if (told !== 'newer' && told !== 'refused') return
    newer ||= told === 'newer'
    turn_to(told)
  })
  workers.startMessages()

  const query = new URLSearchParams(window.location.search)
  if (query.has('guest')) return
  const shown = page_mark(document)
  if (shown !== null) workers.controller?.postMessage({ board_shown: shown })

  // Opening the page asked the computer for its own already.
  let looked_ms = Date.now()
  look = () => {
    if (shown === null || Date.now() - looked_ms < look_every_ms) return
    looked_ms = Date.now()
    workers.controller?.postMessage({ board_shown: shown, board_look: true })
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      left_ms = Date.now()
      return
    }
    if (left_ms !== null && Date.now() - left_ms >= away_ms_min) touched = false
    look()
    if (newer) turn_to('newer')
  })
  // A computer that was started again may run a newer build.
  window.addEventListener('board-line', (event) => {
    if ((event as CustomEvent<{ at: string }>).detail.at === 'open') look()
  })

  window.setTimeout(() => {
    // Read again: a code the computer refused has left the address by now (main_app.tsx).
    const code = new URLSearchParams(window.location.search).get('device')
    void workers.ready.then((ready) => ready.active?.postMessage({ board_keep: { code } }))
  }, keep_after_ms)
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
