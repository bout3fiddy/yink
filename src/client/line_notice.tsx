// What the page says when the network it is on will not let it reach its computer
// (direct_road.ts): that it cannot, and what about the network is in the way, so the person
// knows to try another. It goes when the two meet, as it came. While the page is finding its
// computer again, as on a phone opened after a while, it says that: what is shown may be old.

import { useEffect, useState } from 'react'
import { blocked_words, why_words, type Why } from '../shared/direct_why'
import { icon_offline } from './icons'
import { Presence } from './motion'
import { Notice } from './notice'
import { use_steady_online } from './steady_online'

function blocked_now(): Why | null {
  const { boardLine, boardLineWhy } = document.documentElement.dataset
  const why = boardLine === 'blocked' && boardLineWhy !== undefined ? boardLineWhy : null
  return why !== null && why in why_words ? (why as Why) : null
}

// Why the page's line is blocked, or null while it is not.
export function use_line_blocked(): Why | null {
  const [why, why_set] = useState<Why | null>(blocked_now)

  useEffect(() => {
    const look = () => why_set(blocked_now())
    window.addEventListener('board-line', look)
    look()
    return () => window.removeEventListener('board-line', look)
  }, [])

  return why
}

// Whether the page is looking for its computer now, and has no line to it.
function use_line_sought(): boolean {
  const [sought, sought_set] = useState(false)

  useEffect(() => {
    const look = () => {
      const at = document.documentElement.dataset.boardLine
      sought_set(at === 'meeting' || at === 'unmet')
    }
    window.addEventListener('board-line', look)
    look()
    return () => window.removeEventListener('board-line', look)
  }, [])

  return sought
}

// `lost`: the computer did not answer the page's last question. Null on a board, which says so
// itself, in words about the drawing.
export function LineNotice({ lost }: { lost: boolean | null }) {
  const why = use_line_blocked()
  const sought = use_line_sought()
  const found = use_steady_online(lost === null || !(lost || sought))
  const said = why !== null ? blocked_words(why) : found ? null : 'Reconnecting'
  return (
    <Presence show={said !== null}>
      {said !== null && <Notice floating icon={icon_offline} text={said} />}
    </Presence>
  )
}
