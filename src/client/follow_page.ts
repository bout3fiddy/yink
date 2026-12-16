// A mounted board follows page turns. Apart from follow_bindings.ts, which Home uses, so that
// Home does not load the canvas.

import { useEffect } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import type { FollowPlace } from '../shared/follow_state'
import { after_arrival } from './board_loading'
import { follow_hub } from './follow_client'

// Keep a mounted board editor's active page aligned with remote page turns.
export function use_follow_page(session: string, editor: Editor | null): void {
  useEffect(() => {
    if (editor === null) return
    let cancel = () => {}
    const turn = (place: FollowPlace) => {
      cancel()
      if (place.board !== session || place.page === null) return
      const target = place.page as TLPageId
      if (editor.getCurrentPageId() === target) return
      cancel = after_arrival(editor.store, () => {
        if (editor.getPage(target) && editor.getCurrentPageId() !== target) {
          editor.setCurrentPage(target)
        }
      })
    }
    const latest = follow_hub.latest_place()
    if (latest !== null && latest.seq > 0) turn(latest)
    const stop = follow_hub.on_place(turn)
    return () => {
      cancel()
      stop()
    }
  }, [session, editor])
}
