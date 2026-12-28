import { createContext, useLayoutEffect, useState, type ReactNode } from 'react'
import type { Editor } from 'tldraw'
import { use_features } from './features_data'
import { LiveSession } from './live_session'

export const LiveBoard = createContext<LiveSession | null>(null)
export const LiveReader = createContext(true)

// Only the owner's drawing page supplies this context. A guest, render, thumbnail or
// screen with the switch off sees the ordinary shape and can never start a document.
export function LiveProvider(props: { editor: Editor | null; children: ReactNode }) {
  const { editor, children } = props
  const [session] = useState(() => new LiveSession())
  const enabled = use_features()?.components === true
  useLayoutEffect(() => {
    if (!enabled || !editor) return
    return session.listen(editor)
  }, [editor, session, enabled])
  return (
    <LiveReader.Provider value={false}>
      <LiveBoard.Provider value={enabled && editor ? session : null}>
        {children}
      </LiveBoard.Provider>
    </LiveReader.Provider>
  )
}
