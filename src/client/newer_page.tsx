// Update: a newer Yink is on the computer than the one on this page, and the person is using the
// page, so it does not change by itself (kept_page.ts). An app saved to a home screen has no
// reload of its own: it had to be closed and opened again (2026-12-25). One press loads the newer
// page, once every stroke, recording and upload is with the computer; pressed again while it
// waits for that, it lets it be. It stands wherever the
// person is: by Menu on a board, over Settings in the list of boards, and at the foot of a
// phone's Home.

import { useEffect } from 'react'
import { Button } from './button'
import { use_features } from './features_data'
import { icon_update } from './icons'
import { kept_watch, offer_take, use_offer } from './kept_page'
import { Spinner } from './spinner'

type Place = 'stone' | 'foot' | 'row'

const said = { ready: 'Update', saving: 'Saving first', loading: 'Updating' }

export function UpdateOffer({ place }: { place: Place }) {
  const on = use_features()?.page_update === true
  const offer = use_offer()
  // The page keeps asking while something can show what it finds.
  useEffect(() => (on ? kept_watch() : undefined), [on])
  if (!on || offer === 'none') return null

  return (
    <div className="update-offer" data-place={place}>
      <Button kind="action" title="Load the newest Yink" onClick={offer_take}>
        {offer === 'ready' ? icon_update : <Spinner />}
        <span aria-live="polite">{said[offer]}</span>
      </Button>
    </div>
  )
}
