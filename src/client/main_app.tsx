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

licence_ping_install(window)

roads_install()
kept_page_install()

const root = document.getElementById('root')
assert(root !== null, 'the page has a root element')

const page = board_page_parse(window.location.pathname) ?? {
  id: null,
  role: 'draw' as const,
}

if (location.pathname.endsWith('/draw')) {
  const path = page.id === null ? '/' : board_draw_path(page.id)
  history.replaceState(history.state, '', path + location.search + location.hash)
}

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

if (native) telemetry_install(document)

stage_lent_install()
if (page.id !== null) canvas_fetch()

function pairing_retired(): void {
  if (/(^|[#&])(enroll|pair)=/.test(location.hash)) {
    history.replaceState(history.state, '', location.pathname + location.search)
  }

  try {
    for (const store of [localStorage, sessionStorage]) {

      for (let i = store.length - 1; i >= 0; i--) {
        const name = store.key(i)

        if (name?.startsWith('board.pair.')) store.removeItem(name)
      }
    }
  } catch {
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
