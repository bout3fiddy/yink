import { home_press_hold } from './home_press'

const paint_wait_ms = 100

function painted(): Promise<void> {
  if (document.documentElement.dataset.homeKept === undefined) return Promise.resolve()

  home_press_hold()

  if (document.visibilityState !== 'visible') return Promise.resolve()

  return new Promise((done) => {
    window.setTimeout(done, paint_wait_ms)
    window.requestAnimationFrame(() => window.setTimeout(done, 0))
  })
}

void painted().then(() => import('./main_app'))
