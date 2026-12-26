import { useLayoutEffect, useRef, useState } from 'react'

// The width a part is given, so its words keep their size and only its marks stretch.
export function use_width<Sized extends HTMLElement>() {
  const ref = useRef<Sized>(null)
  const [w, set_w] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (node === null) return
    const measure = () => set_w(Math.floor(node.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { ref, w }
}
