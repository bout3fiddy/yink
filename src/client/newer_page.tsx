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

export function use_update_offered(): boolean {
  const on = use_on()
  return use_offer() !== 'none' && on
}

export function use_update_watch(): void {
  const on = use_on()
  useEffect(() => (on ? kept_watch() : undefined), [on])
}
