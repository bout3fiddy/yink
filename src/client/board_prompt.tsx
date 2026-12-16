// A board's own words to its agents: what the board is for and how its people like things done,
// kept in the board's folder on the Mac, where its agents read and add to them. Opened from the
// board's menu, over the page; Escape or Done puts it away. The words come a moment after the
// sheet, and it grows to them rather than jumping.

import { useId, useState } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { board_prompt_length_max, board_prompt_read, board_prompt_write } from './settings_data'
import { use_visit } from './visit'
import { Button } from './button'
import { use_dialog } from './confirm_delete'
import { Grow } from './motion'
import { KeptField } from './settings_parts'
import './settings_page.css'

type Props = { session: BoardSession; onClose: () => void }

export function BoardPrompt({ session, onClose }: Props) {
  const [kept, kept_set] = useState<string | null>(null)
  const id = useId()
  const { dialog, leave } = use_dialog(onClose, false)
  use_visit((gone) => {
    void board_prompt_read(session.id, gone).then((text) => {
      if (!gone.aborted) kept_set(text ?? '')
    })
  }, [session.id])
  return (
    <dialog className="rail__confirm board-prompt" aria-labelledby={id} {...dialog}>
      <h3 id={id}>{board_label(session)}</h3>
      <Grow>
        {kept !== null && (
          <KeptField
            label="Board prompt"
            placeholder="What this board's agents should know"
            length_max={board_prompt_length_max}
            kept={kept}
            save={(text, base) => board_prompt_write(session.id, text, base)}
          />
        )}
      </Grow>
      <div className="sheet-foot">
        <Button kind="main" onClick={() => leave(onClose)}>
          Done
        </Button>
      </div>
    </dialog>
  )
}
