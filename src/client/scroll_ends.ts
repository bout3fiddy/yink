import { useCallback, useEffect, useRef, useState } from 'react'
import { assert } from '../shared/assert'

export type ScrollAxis = 'x' | 'y'

export function use_scroll_ends<T extends HTMLElement>(axis: ScrollAxis, key: unknown) {
  const ref = useRef<T>(null)
  const [ends, ends_set] = useState({ before: false, after: false })
  const measure = useCallback(() => {
    const scroller = ref.current

    if (scroller === null) return

    const [at, shown, whole] =
      axis === 'x'
        ? [scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth]
        : [scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight]
    assert(whole >= shown, 'a scroller holds at least what it shows')
    const before = at > 1
    const after = at + shown < whole - 1
    ends_set((was) => (was.before === before && was.after === after ? was : { before, after }))
  }, [axis])
  useEffect(() => {
    const scroller = ref.current

    if (scroller === null) return

    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(scroller)

    for (const held of scroller.children) watch.observe(held)

    scroller.addEventListener('animationend', measure)
    scroller.addEventListener('transitionend', measure)
    return () => {
      watch.disconnect()
      scroller.removeEventListener('animationend', measure)
      scroller.removeEventListener('transitionend', measure)
    }
  }, [measure, key])
  return {
    ref,
    measure,
    props: {
      ref,
      onScroll: measure,
      'data-before': ends.before,
      'data-after': ends.after,
    },
  }
}
