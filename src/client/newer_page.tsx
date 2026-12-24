// Update: a newer Yink is on the computer than the one on this page, and the person is using the
// page, so it does not change by itself (kept_page.ts). An app saved to a home screen has no
// reload of its own: it had to be closed and opened again (2026-12-25). One press loads the newer
// page, once every stroke, recording and upload is with the computer; pressed again while it
// waits for that, it lets it be. It stands in one place and no other, over Settings in the list
// of boards: the person had it taken off the board and off a phone's Home (2026-12-25).

import { useEffect } from 'react'
import { Button } from './button'
import { use_features } from './features_data'
import { icon_newer } from './icons'
import { kept_watch, offer_take, use_offer } from './kept_page'
import { Spinner } from './spinner'

const said = { ready: 'Update', saving: 'Saving first', loading: 'Updating' }

const use_on = (): boolean => use_features()?.page_update === true

export function UpdateOffer() {
  const on = use_on()
  const offer = use_offer()
  if (!on || offer === 'none') return null

  return (
    <div className="update-offer">
      <Button kind="action" title="Load the newest Yink" onClick={offer_take}>
        {offer === 'ready' ? icon_newer : <Spinner />}
        <span aria-live="polite">{said[offer]}</span>
      </Button>
    </div>
  )
}

// Whether the list of boards shows Update now, so nothing else need say it.
export function use_update_offered(): boolean {
  const on = use_on()
  return use_offer() !== 'none' && on
}

// Asks while the list is closed too, so that Update is there as it opens.
export function use_update_watch(): void {
  const on = use_on()
  useEffect(() => (on ? kept_watch() : undefined), [on])
}
