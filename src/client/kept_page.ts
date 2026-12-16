// The page's side of the app kept on this device (public/sw.js): it asks to be kept, gives its
// place to a newer build while nobody has touched it, and empties the device when the computer
// turns it away. formal/KeptPage.tla has the rules.

import { kept_forget } from './kept'

// Long enough after opening that keeping the app takes nothing from showing it.
const keep_after_ms = 3000
const reloaded_kept = 'yink.page.reloaded'
// A page that reloads for a newer build reloads once in this long, whatever it is told.
const reload_every_ms = 30_000

export type PageTold = 'newer' | 'refused'

// What the page does with the worker's word. `touched`: a hand was laid on this page, which may
// be drawing, speaking or halfway through a word: it stays until it is opened again.
export function page_turn(
  told: PageTold, touched: boolean, reloaded_ms: number | null, now_ms: number,
): 'forget' | 'reload' | 'stay' {
  if (told === 'refused') return 'forget'
  const just_reloaded = reloaded_ms !== null && now_ms - reloaded_ms < reload_every_ms
  return touched || just_reloaded ? 'stay' : 'reload'
}

// Once, on a page that has a worker to ask.
export function kept_page_install(): void {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (window.location.protocol !== 'https:' || workers === undefined) return

  let touched = false
  const touch = () => (touched = true)
  for (const kind of ['pointerdown', 'keydown', 'input']) {
    window.addEventListener(kind, touch, { capture: true, once: true, passive: true })
  }

  workers.addEventListener('message', (event) => {
    const told = (event.data as { board_page?: unknown } | null)?.board_page
    if (told !== 'newer' && told !== 'refused') return

    const turn = page_turn(told, touched, reloaded_read(), Date.now())
    if (turn === 'stay') return
    if (turn === 'forget') kept_forget()
    reloaded_write(Date.now())
    window.location.reload()
  })
  workers.startMessages()

  const query = new URLSearchParams(window.location.search)
  if (query.has('guest')) return
  const shown = page_mark(document)
  if (shown !== null) workers.controller?.postMessage({ board_shown: shown })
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
