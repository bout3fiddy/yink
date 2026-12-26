// The parts of the drawing library that keep a drawing in step with a board, without those that
// show it: the real store, schema and signals. The editor and its shapes on a screen are left out.

import { react } from '@tldraw/state'
import { createTLSchema } from '@tldraw/tlschema'
import { useEffect, useMemo, useRef, useState } from './shim_react'

export * from '@tldraw/state'
export * from '@tldraw/store'
export * from '@tldraw/tlschema'
export { uniqueId } from '@tldraw/utils'
// Resolved by the packer to the editor's own files, one by one.
export { createTLStore, defaultUserStore } from 'tldraw-editor/config/createTLStore.mjs'
export { TAB_ID } from 'tldraw-editor/config/TLSessionStateSnapshot.mjs'
export {
  defaultUserPreferences, getUserPreferences,
} from 'tldraw-editor/config/TLUserPreferences.mjs'
export { resolveThemes } from 'tldraw-editor/editor/managers/ThemeManager/ThemeManager.mjs'
export { tlenv } from 'tldraw-editor/globals/environment.mjs'

export const useTLSchemaFromUtils = () => useMemo(() => createTLSchema(), [])
export const useRefState = useState

export function useEvent<T extends (...args: never[]) => unknown>(run: T): T {
  const latest = useRef(run)
  latest.current = run
  return useMemo(() => ((...args: never[]) => latest.current(...args)) as T, [])
}
export const useReactiveEvent = useEvent

export function useValue<T>(name: string, read: () => T, deps: readonly unknown[]): T {
  const [value, set] = useState<{ of: T } | null>(null)
  const now = useMemo(read, [...deps, value])
  useEffect(() => react(name, () => set({ of: read() })), deps)
  return now
}

class OverlayUtil {}
export {
  OverlayUtil as CollaboratorBrushOverlayUtil,
  OverlayUtil as CollaboratorHintOverlayUtil,
  OverlayUtil as CollaboratorScribbleOverlayUtil,
  OverlayUtil as CollaboratorShapeIndicatorOverlayUtil,
}
