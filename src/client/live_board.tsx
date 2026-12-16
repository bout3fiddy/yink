import { createContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { createShapeId, toRichText, type Editor } from 'tldraw'
import { use_board_menu } from './board_menu'
import { use_features } from './features_data'
import { icon_plus } from './icons'
import { LiveSession } from './live_session'
import { starter } from './live_example'

export const LiveBoard = createContext<LiveSession | null>(null)

function insert(editor: Editor, session: LiveSession) {
  const { center, w, h } = editor.getViewportPageBounds()
  const z = editor.getZoomLevel()
  const width = Math.min(560, Math.max(300, w * z - 70))
  const height = Math.min(420, Math.max(220, h * z - 150))
  const id = createShapeId()
  const page = editor.getCurrentPageId()
  const x = center.x - width / 2
  const y = center.y - height / 2
  editor.markHistoryStoppingPoint('Add component')
  editor.setCurrentTool('select')
  editor.selectNone()
  editor.createShape({
    id, type: 'geo', parentId: page, x, y,
    props: {
      w: width, h: height, fill: 'solid', color: 'black', dash: 'solid',
      richText: toRichText(starter.name), font: 'mono', size: 's',
    },
    meta: { live: starter },
  })
  const box = editor.getShapePageBounds(id)
  if (box && (z < 0.8 || z > 1.2)) editor.zoomToBounds(box, { targetZoom: 1 })
  session.focus({ id, mode: 'code' })
}

// Only the owner's drawing page supplies this context. A guest, render, thumbnail or
// screen with the switch off sees the ordinary shape and can never start a document.
export function LiveProvider(props: { editor: Editor | null; children: ReactNode }) {
  const { editor, children } = props
  const [session] = useState(() => new LiveSession())
  const enabled = use_features()?.components === true
  const menu = useMemo(() => {
    if (!editor || !enabled) return []
    return [{
      label: 'Add live component',
      icon: icon_plus,
      disabled: false,
      run: () => insert(editor, session),
    }]
  }, [editor, session, enabled])
  use_board_menu(menu)
  useLayoutEffect(() => {
    if (!enabled || !editor) return
    return session.listen(editor)
  }, [editor, session, enabled])
  return (
    <LiveBoard.Provider value={enabled && editor ? session : null}>
      {children}
    </LiveBoard.Provider>
  )
}
