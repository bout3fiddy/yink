type Contact = { readonly pointer: number }
export type Gesture<P extends Contact> =
  | { phase: 'free' }
  | { phase: 'press' | 'pan' | 'select'; press: P }
  | { phase: 'pinch' | 'draining'; pointers: Set<number> }

export function join<P extends Contact>(owner: Gesture<P>, pointer?: number): Gesture<P> {
  if (owner.phase === 'free') return owner
  const pointers = 'press' in owner ? new Set([owner.press.pointer]) : owner.pointers
  if (pointer !== undefined) pointers.add(pointer)
  return { phase: 'pinch', pointers }
}

export function lift<P extends Contact>(owner: Gesture<P>, pointer: number): Gesture<P> {
  if (owner.phase === 'free') return owner
  if ('press' in owner) return owner.press.pointer === pointer ? { phase: 'free' } : owner
  if (!owner.pointers.delete(pointer)) return owner
  const { pointers } = owner
  if (pointers.size === 0) return { phase: 'free' }
  return { phase: pointers.size === 1 ? 'draining' : 'pinch', pointers }
}

export function holding<P extends Contact>(owner: Gesture<P>, press: P): boolean {
  return owner.phase === 'press' && owner.press === press
}
