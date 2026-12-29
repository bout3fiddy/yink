import { useEffect } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import type { FollowPlace } from '../shared/follow_state'
import { after_arrival, arrival_watch } from './board_loading'
import { follow_hub } from './follow_client'

export function use_follow_page(session: string, editor: Editor | null): void {
  useEffect(() => {
    if (editor === null) return
    let cancel = () => {}
    const turn = (place: FollowPlace) => {
      cancel()
      if (place.board !== session || place.page === null) return
      const target = place.page as TLPageId
      if (editor.getCurrentPageId() === target) return
      let stop = () => {}
      const arrived = after_arrival(editor.store, () => {
        stop = arrival_watch(() => !!editor.getPage(target), () => {
          if (editor.getCurrentPageId() !== target) editor.setCurrentPage(target)
        })
      })
      cancel = () => {
        arrived()
        stop()
      }
    }
    const latest = follow_hub.latest_place()
    if (latest !== null && latest.seq > 0) turn(latest)
    const stop = follow_hub.on_place(turn)
    const stop_turns = follow_hub.on_local_page_turn((turned) => {
      if (turned === session) cancel()
    })
    return () => {
      cancel()
      stop()
      stop_turns()
    }
  }, [session, editor])
}
