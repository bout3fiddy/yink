// A press is identified by its object as well as by its pointer. Browsers can
// reuse the number after a lost lift while the old hold callback is pending.
type Contact = { readonly pointer: number }
export type Gesture<P extends Contact> =
  | { phase: 'free' }
  | { phase: 'press' | 'pan' | 'select'; press: P }
  | { phase: 'pinch' | 'draining'; pointers: Set<number> }

// A game control can take the second pointer. In that case the canvas sees
// only its touchstart and needs to consume only the original pointer's lift.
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
