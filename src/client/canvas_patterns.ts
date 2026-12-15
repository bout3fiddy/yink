// A flat fill never needs the SDK's canvas tiles. Remember the first
// patterned shape per editor, so hiding it and showing it again is free.
import { atom, type Atom, type Editor } from 'tldraw'

const patterns = new WeakMap<Editor, Atom<boolean>>()

export function pattern_needed(editor: Editor) {
  const held = patterns.get(editor)
  if (held) return held
  const needed = atom('pattern fills needed', false)
  patterns.set(editor, needed)
  return needed
}
