// A board's packs: which crafts its agents are taught. A pack this computer keeps is a line
// with a switch; one it does not keep yet says Get, which fetches it and switches it on here.
// Opened from the board's menu: over the page on an iPad, from the foot of the screen on a
// phone. Escape, Done or a touch outside puts it away; All packs goes to Packs. The packs come a
// moment after the sheet, and it grows to them rather than jumping.

import { useId } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { path_packs } from './home_place'
import { PackFailed, PackMore, PacksStatus, PackWords } from './packs_page'
import { use_packs } from './packs_use'
import './settings_page.css'
import { Button, ButtonLink } from './button'
import { SwitchRow } from './settings_parts'
import { use_dialog } from './confirm_delete'
import { Grow } from './motion'

type Props = { session: BoardSession; onClose: () => void }

// Packs is a place of the app, at an address of its own: going there is a step in the page's
// history, which the app follows as it follows Back.
function packs_go(): void {
  window.history.pushState(null, '', path_packs)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function BoardPacks({ session, onClose }: Props) {
  const asked = use_packs(session.id)
  const { seen, give } = asked
  // Those kept come first, with their switches; then those there are to get.
  const kept = seen.packs?.filter((pack) => pack.version !== null) ?? []
  const more = seen.packs?.filter((pack) => pack.version === null) ?? []
  const id = useId()
  const { dialog, leave } = use_dialog(onClose, true)
  return (
    <dialog className="rail__confirm board-packs" aria-labelledby={id} {...dialog}>
      <Grow>
        <div className="board-packs__sheet">
          <h3 id={id}>{board_label(session)}</h3>
          <p className="packs__lede">What this board's agents are taught</p>
          <ul className="settings__list board-packs__list" aria-label="Packs">
            {kept.map((pack) => (
              <li key={pack.name} className="packs__pack">
                <SwitchRow
                  on={pack.on}
                  label={pack.title}
                  className="settings__row"
                  onToggle={() => give(pack.name, !pack.on)}
                >
                  <PackWords pack={pack} />
                </SwitchRow>
                <PackFailed pack={pack} seen={seen} />
              </li>
            ))}
            {more.map((pack) => (
              <PackMore key={pack.name} pack={pack} asked={asked} />
            ))}
          </ul>
          <PacksStatus seen={seen} />
          <div className="sheet-foot">
            <ButtonLink
              kind="quiet"
              href={path_packs}
              onClick={(event) => {
                event.preventDefault()
                leave(() => {
                  onClose()
                  packs_go()
                })
              }}
            >
              See all packs
            </ButtonLink>
            <Button kind="main" onClick={() => leave(onClose)}>
              Done
            </Button>
          </div>
        </div>
      </Grow>
    </dialog>
  )
}
