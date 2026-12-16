// The first script of the page. Where the page already shows Home as this device last saw it
// (the script in index.html, home_snapshot.ts), the screen gets it before the app is read and
// run: the picture would wait behind that work.

import { home_press_hold } from './home_press'

const paint_wait_ms = 100

function painted(): Promise<void> {
  if (document.documentElement.dataset.homeKept === undefined) return Promise.resolve()

  home_press_hold()

  // A page opened behind another draws no frames: it waits for none.
  if (document.visibilityState !== 'visible') return Promise.resolve()

  return new Promise((done) => {
    window.setTimeout(done, paint_wait_ms)
    window.requestAnimationFrame(() => window.setTimeout(done, 0))
  })
}

void painted().then(() => import('./main_app'))
