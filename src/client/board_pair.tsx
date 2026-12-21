// Reuse the Mac's pairing control in the same corner as chat.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { board_query } from '../shared/board_session'
import { header_board_stage } from '../shared/whiteboard'
import { path_pairing } from '../shared/constants'
import { icon_pair } from './icons'
import { Presence } from './motion'
import { QrCode } from './qr_code'
import { Button } from './button'

type Pairing = { url: string; modules: string[] }

const pair_sheet_id = 'stage-pair'

// Opening this board on an iPad: one instrument at the top right, beside Chat. Pressed, it
// shows the board's draw link as a QR on a sheet under it; pressed again, Close, or Escape puts
// the sheet away, and it goes back into the button as it came. The QR is the plain link:
// scanning it grants nothing a typed link does not. The sheet says what to do with the code and
// never spells the address out.
export function BoardPair({ session }: { session: string }) {
  const [open, open_set] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return

    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(root.current!)) open_set(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  const key_down = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !open) return

    event.preventDefault()
    trigger.current?.focus()
    open_set(false)
  }
  return (
    <div
      ref={root}
      className="pair"
      onKeyDown={key_down}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) open_set(false)
      }}
    >
      <div className="pair__frame">
        <Button
          kind="icon"
          className="pair__button"
          ref={trigger}
          title="Open on a phone or tablet"
          aria-label="Open on a phone or tablet"
          aria-expanded={open}
          aria-controls={pair_sheet_id}
          onClick={(event) => {
            event.currentTarget.focus()
            open_set(!open)
          }}
        >
          {icon_pair}
        </Button>
      </div>
      <Presence show={open}>
        <PairSheet session={session} onClose={() => open_set(false)} />
      </Presence>
    </div>
  )
}

function PairSheet({ session, onClose }: { session: string; onClose: () => void }) {
  const pairing = use_pairing(session)

  return (
    <aside
      id={pair_sheet_id}
      className="pair__sheet"
      aria-label="Open on a phone or tablet"
      tabIndex={-1}
    >
      <div className="pair__tile">
        {pairing ? (
          <QrCode modules={pairing.modules} />
        ) : (
          <p className="pair__status">
            {pairing === undefined
              ? 'Loading QR code…'
              : 'Could not load the code. Close and reopen to retry.'}
          </p>
        )}
      </div>
      <div className="pair__words">
        <header className="pair__head">
          <h2 className="pair__title">Open on a phone or tablet</h2>
          <Button kind="close" className="pair__close" aria-label="Close" onClick={onClose} />
        </header>
        <p className="pair__how">Point its camera at the code.</p>
        <p className="pair__only">For your own devices: it opens every board</p>
      </div>
    </aside>
  )
}

// The QR opens Home and pairs the new device.
function use_pairing(session: string): Pairing | null | undefined {
  const [pairing, pairing_set] = useState<Pairing | null>()
  useEffect(() => {
    const controller = new AbortController()
    const headers = { [header_board_stage]: 'browser-qr' }
    const init = { headers, cache: 'no-store', signal: controller.signal } as const
    fetch(`${path_pairing}?${board_query(session)}`, init)
      .then((response) => (response.ok ? (response.json() as Promise<Pairing>) : null))
      .then((loaded) => {
        if (!controller.signal.aborted) pairing_set(loaded)
      })
      .catch(() => {
        if (!controller.signal.aborted) pairing_set(null)
      })
    return () => controller.abort()
  }, [session])
  return pairing
}
