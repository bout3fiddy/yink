// Home and board links open the same editor on every device.
import './app_styles'
import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { assert } from '../shared/assert'
import { board_draw_path, board_page_parse } from '../shared/board_session'
import { App } from './app'
import { generation_valid } from '../shared/generation'
import { page_generation } from './page_generation'
import { focus_press_install } from './focus_press'
import { touch_wake_install } from './touch_wake'
import { telemetry_install } from './telemetry'
import { Button } from './button'
import { Notice } from './notice'
import { kept_page_install } from './kept_page'
import { canvas_fetch } from './late_pages'
import { stage_lent_install } from './stage_lent'
import { device_pair } from './chat_delivery'
import { licence_ping_install } from './licence_ping'
import { roads_install } from './roads'

// Before tldraw's licence check can report this page's address with its pairing code in it.
licence_ping_install(window)

// A page opened from the handshake server talks straight to the computer when it is at home with
// it.
roads_install()
kept_page_install()

const root = document.getElementById('root')
assert(root !== null, 'the page has a root element')

const page = board_page_parse(window.location.pathname) ?? {
  id: null,
  role: 'draw' as const,
}

// Canonicalise saved links in place, keeping pairing, guest and navigation parameters.
if (location.pathname.endsWith('/draw')) {
  const path = page.id === null ? '/' : board_draw_path(page.id)
  history.replaceState(history.state, '', path + location.search + location.hash)
}

// Older daemons without either signal cannot safely host this client.
const native =
  page_generation === undefined
    ? document.documentElement.dataset.boardNative === 'true'
    : generation_valid(page_generation)

if (native) {
  pairing_retired()
  device_paired()
  window.addEventListener('hashchange', pairing_retired)
  window.addEventListener('hashchange', device_paired)
}

// An address from a QR or `yink pair` carries a code: it paired this device
// with the Mac as the page opened (http_gate.ts). The code stays in the address while this page
// is open: an icon saved to the home screen from here keeps its own storage and cookies, apart
// from the browser's, and pairs itself with the same code when it first opens. It is kept in the
// query, not after the #, which the person's saved icons lost. A code refused goes. Nothing is
// said on screen either way: the person pairs once and asked not to be told (2026-12-10).
function device_paired(): void {
  const query = new URLSearchParams(location.search)
  const found = [query.get('device'), /^#device=(.*)$/.exec(location.hash)?.[1]]
  const code = found.find((one): one is string => one != null && /^[0-9a-f]{32}$/.test(one))

  if (code === undefined) return

  const address = (action: 'retain' | 'strip') => {
    if (action === 'strip') query.delete('device')
    else query.set('device', code)
    const search = query.toString()
    history.replaceState(history.state, '', location.pathname + (search === '' ? '' : `?${search}`))
  }
  address('retain')

  // Opened by its code, the page has a cookie already: the board tells it the token that goes
  // with it, which replaces any an earlier pairing left here.
  const heard = (outcome: 'paired' | 'kept' | 'refused') => {
    if (outcome === 'kept') return
    if (outcome === 'refused') address('strip')
    document.documentElement.setAttribute('data-device', outcome)
  }
  void device_pair(code).then(heard, () => heard('refused'))
}

document.documentElement.dataset.role = page.role
focus_press_install(document)
touch_wake_install(document)

// What is pressed, and where, told to the person's own Mac (telemetry.ts): on for everyone.
if (native) telemetry_install(document)

stage_lent_install()
if (page.id !== null) canvas_fetch()

// Earlier QR codes put a pairing credential in the address, and earlier pages kept one in this
// browser. Neither grants anything now: the link alone opens the board and its chat. Both are
// taken away before the page renders, so neither lingers in history or storage.
function pairing_retired(): void {
  if (/(^|[#&])(enroll|pair)=/.test(location.hash)) {
    history.replaceState(history.state, '', location.pathname + location.search)
  }

  try {
    for (const store of [localStorage, sessionStorage]) {

      // Backwards, so a removal does not skip its neighbour. Bounded by the store's length.
      for (let i = store.length - 1; i >= 0; i--) {
        const name = store.key(i)

        if (name?.startsWith('board.pair.')) store.removeItem(name)
      }
    }
  } catch {
    // Restricted storage holds nothing this page could have written.
  }

  assert(!/(^|[#&])enroll=/.test(location.hash), 'no enrollment code stays in the address')
}

class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="notice" role="status">
        This part of the page could not load.
        <Button kind="action" className="notice__reload" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    )
  }
}

const render = () =>
  createRoot(root).render(
    <StrictMode>
      <PageBoundary>
        {native ? (
          <App initial={page.id} />
        ) : (
          <Notice text="Unsupported board. Open a board on a computer running Yink." />
        )}
      </PageBoundary>
    </StrictMode>,
  )

render()
